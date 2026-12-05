import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Mail,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  Wifi,
} from 'lucide-react';
import type { MailAccountSummary, OutboundEmailRecord } from '../engine/types';
import { formatBerlinDate } from '../engine/workflows';
import { hermesApi } from '../services/api';

const CARD_CLASS =
  'bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.09] rounded-2xl shadow-[0_1px_2px_rgba(0,0,0,0.03)] overflow-hidden';

const INPUT_CLASS =
  'w-full h-11 sm:h-9 px-3.5 sm:px-3 text-[15px] sm:text-xs rounded-xl border border-black/[0.1] dark:border-white/[0.12] bg-[#F2F2F7]/65 dark:bg-[#2C2C2E] text-[#1D1D1F] dark:text-[#F5F5F7] placeholder:text-[#8E8E93] focus:outline-none focus:bg-white dark:focus:bg-[#3A3A3C] focus:ring-2 focus:ring-[#007AFF]/40';

interface MailAccountsSettingsSectionProps {
  isAdmin: boolean;
  onStatusMessage: (msg: string) => void;
}

export function MailAccountsSettingsSection({
  isAdmin,
  onStatusMessage,
}: MailAccountsSettingsSectionProps) {
  const [accounts, setAccounts] = useState<MailAccountSummary[]>([]);
  const [outbound, setOutbound] = useState<OutboundEmailRecord[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [rotatingId, setRotatingId] = useState<string | null>(null);
  const [rotatePassword, setRotatePassword] = useState('');
  const [formTestResult, setFormTestResult] = useState<string | null>(null);

  // New Account Form State
  const [providerPreset, setProviderPreset] = useState<'icloud' | 'standard_imap'>('icloud');
  const [name, setName] = useState('iCloud Privat');
  const [emailAddress, setEmailAddress] = useState('');
  const [imapHost, setImapHost] = useState('imap.mail.me.com');
  const [imapPort, setImapPort] = useState('993');
  const [imapTls, setImapTls] = useState(true);
  const [smtpEnabled, setSmtpEnabled] = useState(true);
  const [smtpHost, setSmtpHost] = useState('smtp.mail.me.com');
  const [smtpPort, setSmtpPort] = useState('587');
  const [smtpTls, setSmtpTls] = useState(true);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [secretEnvRef, setSecretEnvRef] = useState('');
  const [foldersText, setFoldersText] = useState('INBOX, Sent Messages');
  const [syncIntervalMinutes, setSyncIntervalMinutes] = useState('5');
  const [initialSyncSince, setInitialSyncSince] = useState('');
  const [idleEnabled, setIdleEnabled] = useState(true);
  const [readOnlyMode, setReadOnlyMode] = useState(true);

  const loadMailData = useCallback(async () => {
    try {
      const [accRes, outRes] = await Promise.all([
        hermesApi.listMailAccounts(),
        hermesApi.listOutboundEmails(),
      ]);
      setAccounts(accRes.accounts);
      setOutbound(outRes.outbound);
    } catch {
      // Ignore if uninitialized
    }
  }, []);

  useEffect(() => {
    void loadMailData();
  }, [loadMailData]);

  const applyPreset = (preset: 'icloud' | 'standard_imap') => {
    setProviderPreset(preset);
    if (preset === 'icloud') {
      setName('iCloud Mail');
      setImapHost('imap.mail.me.com');
      setImapPort('993');
      setImapTls(true);
      setSmtpHost('smtp.mail.me.com');
      setSmtpPort('587');
      setSmtpTls(true);
      setFoldersText('INBOX, Sent Messages');
    } else {
      setName('Standard-IMAP Postfach');
      setImapHost('imap.example.de');
      setImapPort('993');
      setImapTls(true);
      setSmtpHost('smtp.example.de');
      setSmtpPort('587');
      setSmtpTls(true);
      setFoldersText('INBOX, Sent');
    }
  };

  const handleCreateAccount = async () => {
    const folders = foldersText
      .split(',')
      .map((f) => f.trim())
      .filter(Boolean);
    try {
      await hermesApi.createMailAccount({
        name: name.trim(),
        providerPreset,
        emailAddress: emailAddress.trim(),
        imapHost: imapHost.trim(),
        imapPort: Number(imapPort) || 993,
        imapTls,
        smtpHost: smtpEnabled && smtpHost.trim() ? smtpHost.trim() : undefined,
        smtpPort: smtpEnabled ? Number(smtpPort) || 587 : undefined,
        smtpTls,
        smtpEnabled,
        username: username.trim() || emailAddress.trim(),
        password: password.trim() || undefined,
        secretEnvRef: secretEnvRef.trim() || undefined,
        folders: folders.length > 0 ? folders : ['INBOX'],
        syncIntervalMinutes: Math.max(1, Number(syncIntervalMinutes) || 5),
        idleEnabled,
        readOnlyMode,
        initialSyncSince: initialSyncSince.trim() ? new Date(initialSyncSince.trim()).toISOString() : undefined,
        enabled: true,
      });
      setPassword('');
      setShowForm(false);
      setFormTestResult(null);
      await loadMailData();
      onStatusMessage(
        'E-Mail-Konto verschlüsselt (AES-256-GCM) gespeichert. Passwörter werden nie im Klartext zurückgegeben.'
      );
    } catch (err) {
      onStatusMessage(err instanceof Error ? err.message : 'E-Mail-Konto konnte nicht gespeichert werden.');
    }
  };

  const handleTestFormConnection = async () => {
    if (!password.trim()) {
      setFormTestResult('Für den direkten Verbindungstest bitte das App-spezifische Passwort eingeben.');
      return;
    }
    setFormTestResult('Teste IMAP/SMTP-Verbindung…');
    try {
      const res = await hermesApi.testMailConnection({
        imapHost: imapHost.trim(),
        imapPort: Number(imapPort) || 993,
        imapTls,
        smtpHost: smtpEnabled && smtpHost.trim() ? smtpHost.trim() : undefined,
        smtpPort: smtpEnabled ? Number(smtpPort) || 587 : undefined,
        smtpTls,
        username: username.trim() || emailAddress.trim(),
        password: password.trim(),
      });
      const imapMsg = res.imap.reachable
        ? `IMAP OK (${res.imap.latencyMs} ms, ${res.imap.folders?.length ?? 0} Ordner)`
        : `IMAP Fehler: ${res.imap.error ?? 'nicht erreichbar'}`;
      const smtpMsg = res.smtp
        ? res.smtp.reachable
          ? ` · SMTP OK (${res.smtp.latencyMs} ms)`
          : ` · SMTP Fehler: ${res.smtp.error ?? 'nicht erreichbar'}`
        : '';
      setFormTestResult(`${imapMsg}${smtpMsg}`);
    } catch (err) {
      setFormTestResult(err instanceof Error ? err.message : 'Verbindungstest fehlgeschlagen.');
    }
  };

  return (
    <section className={`${CARD_CLASS} p-4 sm:p-5 space-y-5`}>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-display font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] inline-flex items-center gap-2">
            <Mail className="w-4 h-4 text-[#007AFF] dark:text-[#0A84FF]" />
            E-Mail-Konten (Integrierter IMAP- & SMTP-Connector ohne n8n)
          </h2>
          <p className="text-xs text-[#6E6E73] dark:text-[#98989D] mt-0.5">
            Direkte Anbindung für iCloud Mail & Standard-IMAP. Standardmäßig reiner Lesemodus (keine Löschungen oder Markierungen). Passwörter werden per AES-256-GCM mit separatem{' '}
            <span className="font-mono">HERMES_CREDENTIALS_KEY</span> verschlüsselt oder aus{' '}
            <span className="font-mono">.env</span> gelesen.
          </p>
        </div>

        {isAdmin && (
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="inline-flex items-center justify-center gap-1.5 min-h-[40px] sm:min-h-[36px] px-3.5 rounded-xl bg-[#007AFF] dark:bg-[#0A84FF] text-white text-xs font-medium hover:opacity-90 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            {showForm ? 'Formular schließen' : 'Konto hinzufügen'}
          </button>
        )}
      </div>

      {/* Add Account Form */}
      {showForm && isAdmin && (
        <div className="p-4 rounded-2xl bg-[#F2F2F7]/70 dark:bg-[#2C2C2E]/65 border border-black/[0.06] dark:border-white/[0.08] space-y-4 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-[#3A3A3C] dark:text-[#D1D1D6]">Vorlage:</span>
            <button
              type="button"
              onClick={() => applyPreset('icloud')}
              className={`px-3 py-1.5 rounded-lg font-medium transition-colors ${
                providerPreset === 'icloud'
                  ? 'bg-[#007AFF] text-white'
                  : 'bg-white dark:bg-[#1C1C1E] text-[#3A3A3C] dark:text-[#D1D1D6]'
              }`}
            >
              iCloud Mail (App-Passwort)
            </button>
            <button
              type="button"
              onClick={() => applyPreset('standard_imap')}
              className={`px-3 py-1.5 rounded-lg font-medium transition-colors ${
                providerPreset === 'standard_imap'
                  ? 'bg-[#007AFF] text-white'
                  : 'bg-white dark:bg-[#1C1C1E] text-[#3A3A3C] dark:text-[#D1D1D6]'
              }`}
            >
              Standard-IMAP / SMTP
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="mail-name" className="block font-medium text-[#6E6E73] dark:text-[#98989D] mb-1">
                Kontobezeichnung
              </label>
              <input
                id="mail-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <label htmlFor="mail-addr" className="block font-medium text-[#6E6E73] dark:text-[#98989D] mb-1">
                E-Mail-Adresse
              </label>
              <input
                id="mail-addr"
                type="email"
                value={emailAddress}
                onChange={(e) => {
                  setEmailAddress(e.target.value);
                  if (!username) setUsername(e.target.value);
                }}
                placeholder="name@icloud.com"
                className={INPUT_CLASS}
              />
            </div>

            <div>
              <label htmlFor="mail-imap-host" className="block font-medium text-[#6E6E73] dark:text-[#98989D] mb-1">
                IMAP-Server
              </label>
              <input
                id="mail-imap-host"
                type="text"
                value={imapHost}
                onChange={(e) => setImapHost(e.target.value)}
                className={`${INPUT_CLASS} font-mono`}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="mail-imap-port" className="block font-medium text-[#6E6E73] dark:text-[#98989D] mb-1">
                  IMAP-Port
                </label>
                <input
                  id="mail-imap-port"
                  type="number"
                  value={imapPort}
                  onChange={(e) => setImapPort(e.target.value)}
                  className={`${INPUT_CLASS} font-mono`}
                />
              </div>
              <label className="flex items-end pb-2 gap-2 cursor-pointer text-[#3A3A3C] dark:text-[#D1D1D6]">
                <input
                  type="checkbox"
                  checked={imapTls}
                  onChange={(e) => setImapTls(e.target.checked)}
                  className="w-4 h-4 accent-[#007AFF]"
                />
                <span>IMAP TLS</span>
              </label>
            </div>

            <div>
              <label htmlFor="mail-user" className="block font-medium text-[#6E6E73] dark:text-[#98989D] mb-1">
                Benutzername (Login)
              </label>
              <input
                id="mail-user"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="name@icloud.com"
                className={`${INPUT_CLASS} font-mono`}
              />
            </div>
            <div>
              <label htmlFor="mail-pass" className="block font-medium text-[#6E6E73] dark:text-[#98989D] mb-1">
                App-spezifisches Passwort (AES-256-GCM)
              </label>
              <input
                id="mail-pass"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="xxxx-xxxx-xxxx-xxxx"
                className={`${INPUT_CLASS} font-mono`}
              />
            </div>

            <div>
              <label htmlFor="mail-env-ref" className="block font-medium text-[#6E6E73] dark:text-[#98989D] mb-1">
                Alternative: .env Secret-Name (optional)
              </label>
              <input
                id="mail-env-ref"
                type="text"
                value={secretEnvRef}
                onChange={(e) => setSecretEnvRef(e.target.value)}
                placeholder="ICLOUD_APP_PASSWORD"
                className={`${INPUT_CLASS} font-mono`}
              />
            </div>
            <div>
              <label htmlFor="mail-folders" className="block font-medium text-[#6E6E73] dark:text-[#98989D] mb-1">
                Ordner (kommagetrennt)
              </label>
              <input
                id="mail-folders"
                type="text"
                value={foldersText}
                onChange={(e) => setFoldersText(e.target.value)}
                placeholder="INBOX, Sent Messages, Bestellungen"
                className={`${INPUT_CLASS} font-mono`}
              />
            </div>

            <div>
              <label htmlFor="mail-interval" className="block font-medium text-[#6E6E73] dark:text-[#98989D] mb-1">
                Sync-Intervall (Minuten)
              </label>
              <input
                id="mail-interval"
                type="number"
                min={1}
                value={syncIntervalMinutes}
                onChange={(e) => setSyncIntervalMinutes(e.target.value)}
                className={`${INPUT_CLASS} font-mono`}
              />
            </div>
            <div>
              <label htmlFor="mail-since" className="block font-medium text-[#6E6E73] dark:text-[#98989D] mb-1">
                Historischer Erstimport ab Datum (optional)
              </label>
              <input
                id="mail-since"
                type="date"
                value={initialSyncSince}
                onChange={(e) => setInitialSyncSince(e.target.value)}
                className={`${INPUT_CLASS} font-mono`}
              />
            </div>

            <div>
              <label htmlFor="mail-smtp-host" className="block font-medium text-[#6E6E73] dark:text-[#98989D] mb-1">
                SMTP-Server (nur nach Freigabe)
              </label>
              <input
                id="mail-smtp-host"
                type="text"
                disabled={!smtpEnabled}
                value={smtpHost}
                onChange={(e) => setSmtpHost(e.target.value)}
                className={`${INPUT_CLASS} font-mono disabled:opacity-50`}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="mail-smtp-port" className="block font-medium text-[#6E6E73] dark:text-[#98989D] mb-1">
                  SMTP-Port
                </label>
                <input
                  id="mail-smtp-port"
                  type="number"
                  disabled={!smtpEnabled}
                  value={smtpPort}
                  onChange={(e) => setSmtpPort(e.target.value)}
                  className={`${INPUT_CLASS} font-mono disabled:opacity-50`}
                />
              </div>
              <label className="flex items-end pb-2 gap-2 cursor-pointer text-[#3A3A3C] dark:text-[#D1D1D6]">
                <input
                  type="checkbox"
                  checked={smtpEnabled}
                  onChange={(e) => setSmtpEnabled(e.target.checked)}
                  className="w-4 h-4 accent-[#007AFF]"
                />
                <span>SMTP aktiv</span>
              </label>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-5 pt-1 text-[#3A3A3C] dark:text-[#D1D1D6]">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={readOnlyMode}
                onChange={(e) => setReadOnlyMode(e.target.checked)}
                className="w-4 h-4 accent-[#007AFF]"
              />
              <span>Standard-Lesemodus (keine IMAP-Löschungen/Flags)</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={idleEnabled}
                onChange={(e) => setIdleEnabled(e.target.checked)}
                className="w-4 h-4 accent-[#007AFF]"
              />
              <span>IMAP IDLE + Polling-Fallback</span>
            </label>
          </div>

          {formTestResult && (
            <div className="text-[11px] font-mono text-[#007AFF] dark:text-[#409CFF]">{formTestResult}</div>
          )}

          <div className="flex flex-wrap items-center gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => void handleTestFormConnection()}
              className="min-h-[38px] px-3.5 rounded-xl bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.12] text-[#007AFF] dark:text-[#409CFF] font-medium inline-flex items-center gap-1.5"
            >
              <Wifi className="w-3.5 h-3.5" />
              Verbindung testen
            </button>
            <button
              type="button"
              disabled={!name.trim() || !emailAddress.trim() || !imapHost.trim()}
              onClick={() => void handleCreateAccount()}
              className="min-h-[38px] px-4 rounded-xl bg-[#007AFF] dark:bg-[#0A84FF] text-white font-medium disabled:opacity-50"
            >
              Konto verschlüsselt speichern
            </button>
          </div>
        </div>
      )}

      {/* Configured Accounts List */}
      {accounts.length === 0 ? (
        <div className="p-4 rounded-2xl bg-[#F2F2F7]/65 dark:bg-[#2C2C2E]/50 text-xs text-[#6E6E73] dark:text-[#98989D]">
          Noch kein IMAP-Postfach verbunden. Füge ein iCloud-Mail- oder Standard-IMAP-Konto hinzu, um E-Mails ohne n8n direkt abzurufen.
        </div>
      ) : (
        <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08] border-t border-black/[0.06] dark:border-white/[0.08]">
          {accounts.map((acc) => (
            <li key={acc.id} className="py-4 space-y-2.5 text-xs">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[14px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                      {acc.name}
                    </span>
                    <span className="font-mono text-[11px] text-[#8E8E93]">
                      {acc.providerPreset === 'icloud' ? 'iCloud' : 'IMAP'} · {acc.emailAddress}
                    </span>
                    <span
                      className={`font-medium inline-flex items-center gap-1 ${
                        acc.syncStatus === 'error'
                          ? 'text-[#FF3B30] dark:text-[#FF453A]'
                          : acc.enabled
                          ? 'text-[#248A3D] dark:text-[#30D158]'
                          : 'text-[#8E8E93]'
                      }`}
                    >
                      {acc.syncStatus === 'error' ? (
                        <AlertTriangle className="w-3.5 h-3.5" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      )}
                      {acc.enabled ? acc.syncStatus : 'Deaktiviert'}
                    </span>
                  </div>

                  <div className="font-mono text-[11px] text-[#6E6E73] dark:text-[#98989D] flex flex-wrap gap-x-3 gap-y-1 tabular-nums">
                    <span>
                      IMAP: {acc.imapHost}:{acc.imapPort} ({acc.imapTls ? 'TLS' : 'Plain'})
                    </span>
                    {acc.smtpEnabled && acc.smtpHost && (
                      <span>
                        SMTP: {acc.smtpHost}:{acc.smtpPort}
                      </span>
                    )}
                    <span>Ordner: {acc.folders.join(', ')}</span>
                    <span>Intervall: {acc.syncIntervalMinutes} Min.</span>
                    <span>
                      Secret:{' '}
                      {acc.secretEnvRef
                        ? `.env:${acc.secretEnvRef}`
                        : acc.passwordConfigured
                        ? `AES-256-GCM (v${acc.credentialKeyVersion})`
                        : 'fehlt'}
                    </span>
                  </div>

                  <div className="font-mono text-[11px] text-[#8E8E93] flex flex-wrap gap-x-3 gap-y-1 tabular-nums">
                    <span>
                      Letzter Sync: {acc.lastSyncAt ? formatBerlinDate(acc.lastSyncAt, true) : 'Noch nie'}
                    </span>
                    <span>Ordner-Cursor: {acc.cursors.length}</span>
                    <span>Offene Warteschlange: {acc.pendingMessagesCount}</span>
                    <span>{acc.readOnlyMode ? 'Lesemodus (sicher)' : 'Lese-/Schreibmodus'}</span>
                  </div>

                  {acc.lastError && (
                    <div className="text-[#FF3B30] dark:text-[#FF453A]">{acc.lastError}</div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={testingId === acc.id}
                    onClick={async () => {
                      setTestingId(acc.id);
                      try {
                        const res = await hermesApi.testSavedMailAccount(acc.id);
                        onStatusMessage(
                          res.imap.reachable
                            ? `${acc.name}: IMAP erreichbar (${res.imap.latencyMs} ms)${
                                res.smtp ? (res.smtp.reachable ? ' · SMTP OK' : ` · SMTP Fehler: ${res.smtp.error}`) : ''
                              }`
                            : `${acc.name}: IMAP-Test fehlgeschlagen (${res.imap.error ?? 'Fehler'})`
                        );
                      } catch (err) {
                        onStatusMessage(err instanceof Error ? err.message : 'Test fehlgeschlagen.');
                      } finally {
                        setTestingId(null);
                      }
                    }}
                    className="min-h-[34px] px-3 rounded-xl bg-black/[0.05] dark:bg-white/[0.1] text-[#007AFF] dark:text-[#409CFF] font-medium inline-flex items-center gap-1"
                  >
                    <Wifi className="w-3.5 h-3.5" />
                    {testingId === acc.id ? 'Prüfe…' : 'Testen'}
                  </button>

                  <button
                    type="button"
                    disabled={syncingId === acc.id || !acc.enabled}
                    onClick={async () => {
                      setSyncingId(acc.id);
                      try {
                        const res = await hermesApi.syncMailAccountNow(acc.id);
                        setAccounts(res.accounts);
                        onStatusMessage(
                          `${acc.name}: ${res.report.totalNewMessages} neue E-Mail(s) gespeichert, ${res.report.totalQueuedJobs} Auftrag/Aufträge eingereiht.`
                        );
                      } catch (err) {
                        onStatusMessage(err instanceof Error ? err.message : 'Sync fehlgeschlagen.');
                      } finally {
                        setSyncingId(null);
                      }
                    }}
                    className="min-h-[34px] px-3 rounded-xl bg-black/[0.05] dark:bg-white/[0.1] text-[#1D1D1F] dark:text-[#F5F5F7] font-medium inline-flex items-center gap-1 disabled:opacity-45"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    {syncingId === acc.id ? 'Sync…' : 'Jetzt synchronisieren'}
                  </button>

                  {isAdmin && (
                    <>
                      <button
                        type="button"
                        onClick={async () => {
                          await hermesApi.updateMailAccount(acc.id, { enabled: !acc.enabled });
                          await loadMailData();
                        }}
                        className="min-h-[34px] px-3 rounded-xl bg-black/[0.05] dark:bg-white/[0.1] text-[#6E6E73] dark:text-[#AEAEB2] font-medium"
                      >
                        {acc.enabled ? 'Deaktivieren' : 'Aktivieren'}
                      </button>

                      <button
                        type="button"
                        onClick={() => setRotatingId((cur) => (cur === acc.id ? null : acc.id))}
                        className="min-h-[34px] px-3 rounded-xl bg-black/[0.05] dark:bg-white/[0.1] text-[#6E6E73] dark:text-[#AEAEB2] font-medium inline-flex items-center gap-1"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        Rotieren
                      </button>

                      <button
                        type="button"
                        aria-label={`Konto ${acc.name} entfernen`}
                        onClick={async () => {
                          await hermesApi.deleteMailAccount(acc.id);
                          await loadMailData();
                          onStatusMessage(`E-Mail-Konto „${acc.name}“ entfernt.`);
                        }}
                        className="min-h-[34px] px-2.5 rounded-xl text-[#FF3B30] dark:text-[#FF453A] hover:bg-[#FF3B30]/10"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>

              {rotatingId === acc.id && isAdmin && (
                <div className="pt-2 flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
                  <input
                    type="password"
                    value={rotatePassword}
                    onChange={(e) => setRotatePassword(e.target.value)}
                    placeholder="Neues App-Passwort (leer lassen für reine Schlüssel-Rotation)"
                    className={`${INPUT_CLASS} font-mono`}
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await hermesApi.rotateMailSecret(acc.id, rotatePassword.trim() || undefined);
                        setRotatePassword('');
                        setRotatingId(null);
                        await loadMailData();
                        onStatusMessage(`Zugangsdaten für „${acc.name}“ erfolgreich rotiert.`);
                      } catch (err) {
                        onStatusMessage(err instanceof Error ? err.message : 'Rotation fehlgeschlagen.');
                      }
                    }}
                    className="min-h-[36px] px-4 rounded-xl bg-[#007AFF] text-white font-medium whitespace-nowrap"
                  >
                    Jetzt rotieren
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {/* Outbound SMTP Approval-Gated Queue Summary */}
      {outbound.length > 0 && (
        <div className="pt-4 border-t border-black/[0.06] dark:border-white/[0.08] space-y-2.5 text-xs">
          <div className="font-medium text-[#3A3A3C] dark:text-[#D1D1D6] inline-flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-[#007AFF]" />
            SMTP-Postausgang mit Freigabepflicht ({outbound.length})
          </div>
          <ul className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
            {outbound.slice(0, 6).map((item) => (
              <li key={item.id} className="py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                    An {item.toAddresses.join(', ')}: {item.subject}
                  </div>
                  <div className="font-mono text-[11px] text-[#8E8E93]">
                    Freigabe: {item.approvalStatus} · Versand: {item.sendStatus}
                    {item.lastError ? ` · ${item.lastError}` : ''}
                  </div>
                </div>
                {item.approvalStatus === 'approved' && (item.sendStatus === 'queued' || item.sendStatus === 'awaiting_approval') && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const res = await hermesApi.sendOutboundEmail(item.id);
                        await loadMailData();
                        onStatusMessage(res.ok ? 'E-Mail erfolgreich per SMTP versendet.' : res.error || 'Versand gestoppt.');
                      } catch (err) {
                        onStatusMessage(err instanceof Error ? err.message : 'Versand fehlgeschlagen.');
                      }
                    }}
                    className="min-h-[32px] px-3 rounded-xl bg-[#007AFF] text-white font-medium inline-flex items-center gap-1 self-start sm:self-center"
                  >
                    <Send className="w-3 h-3" />
                    Jetzt senden
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
