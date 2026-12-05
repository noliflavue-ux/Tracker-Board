import net from 'net';
import type { AddressInfo } from 'net';

export interface MockImapMessage {
  uid: number;
  messageId: string;
  from: string;
  to: string;
  subject: string;
  body: string;
  date: Date;
  inReplyTo?: string;
  references?: string;
  flags?: string[];
}

export interface MockImapMailbox {
  uidValidity: number;
  messages: MockImapMessage[];
}

export class InProcessImapServer {
  private server: net.Server | null = null;
  public port = 0;
  public readonly host = '127.0.0.1';
  public mailboxes = new Map<string, MockImapMailbox>();
  public expectedUsername: string;
  public expectedPassword: string;
  /** If > 0, forcibly drops the TCP socket on the Nth FETCH command to test disconnect recovery */
  public failAfterFetchCount = 0;
  private fetchCounter = 0;
  public activeSockets = new Set<net.Socket>();

  constructor(options: { username: string; password: string }) {
    this.expectedUsername = options.username;
    this.expectedPassword = options.password;
    this.mailboxes.set('INBOX', { uidValidity: 1001, messages: [] });
  }

  addMessage(folder: string, msg: Omit<MockImapMessage, 'uid'> & { uid?: number }): MockImapMessage {
    let mb = this.mailboxes.get(folder);
    if (!mb) {
      mb = { uidValidity: 2000 + this.mailboxes.size, messages: [] };
      this.mailboxes.set(folder, mb);
    }
    const nextUid = msg.uid ?? (mb.messages.reduce((m, x) => Math.max(m, x.uid), 0) + 1);
    const full: MockImapMessage = {
      ...msg,
      uid: nextUid,
      flags: msg.flags ?? [],
    };
    mb.messages.push(full);
    return full;
  }

  bumpUidValidity(folder: string, newUidValidity: number): void {
    const mb = this.mailboxes.get(folder);
    if (!mb) return;
    mb.uidValidity = newUidValidity;
    // Re-number UIDs from 1 to simulate mailbox rebuild
    mb.messages = mb.messages.map((m, idx) => ({ ...m, uid: idx + 1 }));
  }

  private buildRawRfc822(msg: MockImapMessage): Buffer {
    const headers = [
      `From: ${msg.from}`,
      `To: ${msg.to}`,
      `Subject: ${msg.subject}`,
      `Date: ${msg.date.toUTCString()}`,
      `Message-ID: <${msg.messageId.replace(/[<>]/g, '')}>`,
      msg.inReplyTo ? `In-Reply-To: <${msg.inReplyTo.replace(/[<>]/g, '')}>` : null,
      msg.references ? `References: ${msg.references}` : null,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      msg.body,
    ]
      .filter((line): line is string => line !== null)
      .join('\r\n');
    return Buffer.from(headers, 'utf8');
  }

  private formatInternalDate(d: Date): string {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const mon = months[d.getUTCMonth()];
    const yyyy = d.getUTCFullYear();
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    const ss = String(d.getUTCSeconds()).padStart(2, '0');
    return `${dd}-${mon}-${yyyy} ${hh}:${mm}:${ss} +0000`;
  }

  async start(): Promise<void> {
    this.server = net.createServer((socket) => {
      this.activeSockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => this.activeSockets.delete(socket));

      let buffer = '';
      let authenticated = false;
      let selectedFolder: string | null = null;
      let inIdle = false;
      let idleTag = '';
      let awaitingAuthPlainTag: string | null = null;

      const writeLine = (line: string) => {
        if (!socket.destroyed) socket.write(`${line}\r\n`);
      };

      writeLine('* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR LOGIN IDLE UIDPLUS NAMESPACE] Hermes In-Process IMAP Test Server Ready');

      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let idx: number;
        while ((idx = buffer.indexOf('\r\n')) !== -1) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          if (!line.trim()) continue;

          if (awaitingAuthPlainTag) {
            const tag = awaitingAuthPlainTag;
            awaitingAuthPlainTag = null;
            const decoded = Buffer.from(line.trim(), 'base64').toString('utf8');
            const [, user, pass] = decoded.split('\0');
            if (user === this.expectedUsername && pass === this.expectedPassword) {
              authenticated = true;
              writeLine(`${tag} OK AUTHENTICATE completed`);
            } else {
              writeLine(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials`);
            }
            continue;
          }

          if (inIdle) {
            if (line.trim().toUpperCase() === 'DONE') {
              inIdle = false;
              writeLine(`${idleTag} OK IDLE terminated`);
            }
            continue;
          }

          const firstSpace = line.indexOf(' ');
          if (firstSpace === -1) continue;
          const tag = line.slice(0, firstSpace);
          const rest = line.slice(firstSpace + 1).trim();
          const upper = rest.toUpperCase();

          if (upper === 'CAPABILITY') {
            writeLine('* CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR LOGIN IDLE UIDPLUS NAMESPACE');
            writeLine(`${tag} OK CAPABILITY completed`);
            continue;
          }

          if (upper === 'NOOP') {
            writeLine(`${tag} OK NOOP completed`);
            continue;
          }

          if (upper === 'LOGOUT') {
            writeLine('* BYE Hermes IMAP Test Server logging out');
            writeLine(`${tag} OK LOGOUT completed`);
            socket.end();
            continue;
          }

          if (upper === 'IDLE') {
            inIdle = true;
            idleTag = tag;
            writeLine('+ idling');
            continue;
          }

          if (upper.startsWith('LOGIN ')) {
            const parts = this.parseImapArgs(rest.slice(6));
            const user = parts[0] ?? '';
            const pass = parts[1] ?? '';
            if (user === this.expectedUsername && pass === this.expectedPassword) {
              authenticated = true;
              writeLine(`${tag} OK LOGIN completed`);
            } else {
              writeLine(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials`);
            }
            continue;
          }

          if (upper.startsWith('AUTHENTICATE PLAIN')) {
            const parts = rest.split(/\s+/);
            const b64 = parts[2];
            if (b64) {
              const decoded = Buffer.from(b64, 'base64').toString('utf8');
              const [, user, pass] = decoded.split('\0');
              if (user === this.expectedUsername && pass === this.expectedPassword) {
                authenticated = true;
                writeLine(`${tag} OK AUTHENTICATE completed`);
              } else {
                writeLine(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials`);
              }
            } else {
              awaitingAuthPlainTag = tag;
              writeLine('+ ');
            }
            continue;
          }

          if (!authenticated) {
            writeLine(`${tag} NO Authenticate first`);
            continue;
          }

          if (upper.startsWith('NAMESPACE')) {
            writeLine('* NAMESPACE (("" "/")) NIL NIL');
            writeLine(`${tag} OK NAMESPACE completed`);
            continue;
          }

          if (upper.startsWith('LIST ')) {
            const listArgs = this.parseImapArgs(rest.slice(5));
            const pattern = (listArgs[1] ?? '').replace(/^"|"$/g, '');
            if (pattern === '') {
              // RFC 3501 Section 6.3.8: empty mailbox name queries hierarchy delimiter only
              writeLine('* LIST (\\Noselect) "/" ""');
            } else {
              for (const folderName of this.mailboxes.keys()) {
                if (pattern === '*' || pattern === '%' || folderName.toLowerCase() === pattern.toLowerCase()) {
                  writeLine(`* LIST (\\HasNoChildren) "/" "${folderName}"`);
                }
              }
            }
            writeLine(`${tag} OK LIST completed`);
            continue;
          }

          if (upper.startsWith('STATUS ')) {
            const statusArgs = this.parseImapArgs(rest.slice(7));
            const targetName = statusArgs[0] ?? 'INBOX';
            const foundEntry = Array.from(this.mailboxes.entries()).find(
              ([k]) => k === targetName || k.toLowerCase() === targetName.toLowerCase()
            );
            if (!foundEntry) {
              writeLine(`${tag} NO Mailbox does not exist (${targetName})`);
              continue;
            }
            const [realName, mb] = foundEntry;
            const nextUid = mb.messages.reduce((m, x) => Math.max(m, x.uid), 0) + 1;
            writeLine(`* STATUS "${realName}" (MESSAGES ${mb.messages.length} UIDNEXT ${nextUid} UIDVALIDITY ${mb.uidValidity} UNSEEN ${mb.messages.length})`);
            writeLine(`${tag} OK STATUS completed`);
            continue;
          }

          if (upper.startsWith('EXAMINE ') || upper.startsWith('SELECT ')) {
            const isExamine = upper.startsWith('EXAMINE ');
            const args = this.parseImapArgs(rest.slice(isExamine ? 8 : 7));
            const rawFolder = args[0] ?? 'INBOX';
            const foundEntry = Array.from(this.mailboxes.entries()).find(
              ([k]) => k === rawFolder || k.toLowerCase() === rawFolder.toLowerCase()
            );
            if (!foundEntry) {
              writeLine(`${tag} NO Mailbox does not exist (${rawFolder})`);
              continue;
            }
            const [folder, mb] = foundEntry;
            selectedFolder = folder;
            const nextUid = mb.messages.reduce((m, x) => Math.max(m, x.uid), 0) + 1;
            writeLine(`* ${mb.messages.length} EXISTS`);
            writeLine('* 0 RECENT');
            writeLine(`* OK [UIDVALIDITY ${mb.uidValidity}] UIDs valid`);
            writeLine(`* OK [UIDNEXT ${nextUid}] Predicted next UID`);
            writeLine('* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)');
            writeLine(`${tag} OK [${isExamine ? 'READ-ONLY' : 'READ-WRITE'}] ${isExamine ? 'EXAMINE' : 'SELECT'} completed`);
            continue;
          }

          if (upper === 'CLOSE' || upper === 'UNSELECT') {
            selectedFolder = null;
            writeLine(`${tag} OK CLOSE completed`);
            continue;
          }

          if (upper.startsWith('UID SEARCH')) {
            const mb = selectedFolder ? this.mailboxes.get(selectedFolder) : null;
            if (!mb) {
              writeLine(`${tag} NO No mailbox selected`);
              continue;
            }
            let list = [...mb.messages];
            // Parse UID range like "UID 2:*"
            const uidMatch = rest.match(/UID\s+(\d+):(\*|\d+)/i);
            if (uidMatch) {
              const minUid = Number(uidMatch[1]);
              const maxUid = uidMatch[2] === '*' ? Number.MAX_SAFE_INTEGER : Number(uidMatch[2]);
              list = list.filter((m) => m.uid >= minUid && m.uid <= maxUid);
            }
            const uids = list.map((m) => m.uid).join(' ');
            writeLine(`* SEARCH${uids ? ` ${uids}` : ''}`);
            writeLine(`${tag} OK UID SEARCH completed`);
            continue;
          }

          if (upper.startsWith('UID FETCH ') || upper.startsWith('FETCH ')) {
            const mb = selectedFolder ? this.mailboxes.get(selectedFolder) : null;
            if (!mb) {
              writeLine(`${tag} NO No mailbox selected`);
              continue;
            }

            this.fetchCounter += 1;
            if (this.failAfterFetchCount > 0 && this.fetchCounter >= this.failAfterFetchCount) {
              this.failAfterFetchCount = 0; // Only trigger once so reconnect succeeds
              socket.destroy();
              return;
            }

            const isUid = upper.startsWith('UID FETCH ');
            const afterCmd = rest.slice(isUid ? 10 : 6).trim();
            const seqSpec = afterCmd.split(/\s+/)[0] ?? '1:*';
            const targets = this.selectMessagesBySpec(mb.messages, seqSpec, isUid);

            for (let i = 0; i < targets.length; i++) {
              const msg = targets[i];
              const seqNum = mb.messages.indexOf(msg) + 1;
              const rawBuf = this.buildRawRfc822(msg);
              const flagsStr = (msg.flags ?? []).join(' ');
              const internalDate = this.formatInternalDate(msg.date);
              const wantsBody = /BODY(\.PEEK)?\[\]/i.test(afterCmd) || /RFC822/i.test(afterCmd);

              if (wantsBody) {
                const header = `* ${seqNum} FETCH (UID ${msg.uid} FLAGS (${flagsStr}) INTERNALDATE "${internalDate}" BODY[] {${rawBuf.length}}\r\n`;
                if (!socket.destroyed) {
                  socket.write(header);
                  socket.write(rawBuf);
                  socket.write(')\r\n');
                }
              } else {
                writeLine(`* ${seqNum} FETCH (UID ${msg.uid} FLAGS (${flagsStr}) INTERNALDATE "${internalDate}")`);
              }
            }

            writeLine(`${tag} OK FETCH completed`);
            continue;
          }

          writeLine(`${tag} OK ${rest.split(' ')[0]} completed`);
        }
      });
    });

    await new Promise<void>((resolve) => {
      this.server!.listen(0, this.host, () => {
        this.port = (this.server!.address() as AddressInfo).port;
        resolve();
      });
    });
  }

  private parseImapArgs(input: string): string[] {
    const out: string[] = [];
    const regex = /"([^"]*)"|(\S+)/g;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(input)) !== null) {
      out.push(m[1] !== undefined ? m[1] : m[2]);
    }
    return out;
  }

  private selectMessagesBySpec(messages: MockImapMessage[], spec: string, byUid: boolean): MockImapMessage[] {
    const result: MockImapMessage[] = [];
    const parts = spec.split(',');
    for (const part of parts) {
      if (part.includes(':')) {
        const [aStr, bStr] = part.split(':');
        const min = Number(aStr);
        const max = bStr === '*' ? Number.MAX_SAFE_INTEGER : Number(bStr);
        messages.forEach((m, idx) => {
          const val = byUid ? m.uid : idx + 1;
          if (val >= min && val <= max && !result.includes(m)) result.push(m);
        });
      } else {
        const target = Number(part);
        messages.forEach((m, idx) => {
          const val = byUid ? m.uid : idx + 1;
          if (val === target && !result.includes(m)) result.push(m);
        });
      }
    }
    return result;
  }

  async stop(): Promise<void> {
    for (const sock of this.activeSockets) {
      sock.destroy();
    }
    this.activeSockets.clear();
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
    }
  }
}

export interface CapturedSmtpMessage {
  mailFrom: string;
  rcptTo: string[];
  rawData: string;
  receivedAt: string;
}

export class InProcessSmtpServer {
  private server: net.Server | null = null;
  public port = 0;
  public readonly host = '127.0.0.1';
  public receivedMessages: CapturedSmtpMessage[] = [];
  public expectedUsername: string;
  public expectedPassword: string;
  public activeSockets = new Set<net.Socket>();

  constructor(options: { username: string; password: string }) {
    this.expectedUsername = options.username;
    this.expectedPassword = options.password;
  }

  async start(): Promise<void> {
    this.server = net.createServer((socket) => {
      this.activeSockets.add(socket);
      socket.on('close', () => this.activeSockets.delete(socket));

      let buffer = '';
      let inData = false;
      let dataLines: string[] = [];
      let mailFrom = '';
      let rcptTo: string[] = [];
      let authStage: 'none' | 'login_user' | 'login_pass' = 'none';
      let loginUser = '';

      const writeLine = (line: string) => {
        if (!socket.destroyed) socket.write(`${line}\r\n`);
      };

      writeLine('220 hermes-test-smtp.local ESMTP Ready');

      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let idx: number;
        while ((idx = buffer.indexOf('\r\n')) !== -1) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);

          if (inData) {
            if (line === '.') {
              inData = false;
              this.receivedMessages.push({
                mailFrom,
                rcptTo: [...rcptTo],
                rawData: dataLines.join('\r\n'),
                receivedAt: new Date().toISOString(),
              });
              dataLines = [];
              mailFrom = '';
              rcptTo = [];
              writeLine(`250 2.0.0 Ok: queued as MSG-${this.receivedMessages.length}`);
            } else {
              dataLines.push(line.startsWith('..') ? line.slice(1) : line);
            }
            continue;
          }

          if (authStage === 'login_user') {
            loginUser = Buffer.from(line.trim(), 'base64').toString('utf8');
            authStage = 'login_pass';
            writeLine('334 UGFzc3dvcmQ6');
            continue;
          }

          if (authStage === 'login_pass') {
            const pass = Buffer.from(line.trim(), 'base64').toString('utf8');
            authStage = 'none';
            if (loginUser === this.expectedUsername && pass === this.expectedPassword) {
              writeLine('235 2.7.0 Authentication successful');
            } else {
              writeLine('535 5.7.8 Authentication credentials invalid');
            }
            continue;
          }

          const upper = line.toUpperCase();
          if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
            writeLine('250-hermes-test-smtp.local');
            writeLine('250-AUTH PLAIN LOGIN');
            writeLine('250 SIZE 10485760');
          } else if (upper.startsWith('AUTH PLAIN')) {
            const b64 = line.split(/\s+/)[2];
            if (b64) {
              const [, u, p] = Buffer.from(b64, 'base64').toString('utf8').split('\0');
              if (u === this.expectedUsername && p === this.expectedPassword) {
                writeLine('235 2.7.0 Authentication successful');
              } else {
                writeLine('535 5.7.8 Authentication credentials invalid');
              }
            } else {
              writeLine('334 ');
            }
          } else if (upper === 'AUTH LOGIN') {
            authStage = 'login_user';
            writeLine('334 VXNlcm5hbWU6');
          } else if (upper.startsWith('MAIL FROM:')) {
            mailFrom = line.slice(10).trim().replace(/[<>]/g, '');
            writeLine('250 2.1.0 Ok');
          } else if (upper.startsWith('RCPT TO:')) {
            rcptTo.push(line.slice(8).trim().replace(/[<>]/g, ''));
            writeLine('250 2.1.5 Ok');
          } else if (upper === 'DATA') {
            inData = true;
            dataLines = [];
            writeLine('354 End data with <CR><LF>.<CR><LF>');
          } else if (upper === 'RSET') {
            mailFrom = '';
            rcptTo = [];
            writeLine('250 2.0.0 Ok');
          } else if (upper === 'NOOP') {
            writeLine('250 2.0.0 Ok');
          } else if (upper === 'QUIT') {
            writeLine('221 2.0.0 Bye');
            socket.end();
          } else {
            writeLine('250 Ok');
          }
        }
      });
    });

    await new Promise<void>((resolve) => {
      this.server!.listen(0, this.host, () => {
        this.port = (this.server!.address() as AddressInfo).port;
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    for (const sock of this.activeSockets) {
      sock.destroy();
    }
    this.activeSockets.clear();
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
    }
  }
}
