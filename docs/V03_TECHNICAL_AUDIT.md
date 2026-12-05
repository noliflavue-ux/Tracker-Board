# Hermes Cockpit – V0.3 Technischer Prüfbericht (Standalone ohne n8n)

Stand: V0.3.0  
Basis-Repository: `noliflavue-ux/Tracker-Board` (Ausgangsbasis Commit `b52b494cd7435e9f1e57096d3233144756c9dfdb`)

---

## 1. Gesamtbewertung & Ehrliche Abgrenzung

Hermes Cockpit V0.3 wurde vollständig auf eine **eigenständige Architektur ohne n8n, ohne Redis und ohne verpflichtende Cloud-Abhängigkeiten** umgestellt. Alle 32 automatisierten Testgruppen (`npm run test:all`: 11 Case-Engine-Gruppen + 12 V0.2-Integrationsgruppen + 9 V0.3-Standalone-Gruppen für sämtliche 22 V0.3-Pflichtszenarien) laufen mit **0 Fehlern** durch.

**Transparente Abgrenzung zwischen Sandbox-Prüfung und Live-Tower-Abnahme:**
- **Verifiziert (`PASS`)**: Vollständiger Betrieb über reale In-Process-TCP-IMAP4rev1- und TCP-SMTP-Server (`imapflow`, `mailparser`, `nodemailer`), reale lokale HTTP-Harnesses für Ollama, Vikunja, Paperless-ngx, Telegram und GitHub, echtes PostgreSQL-Schema/Migrationen über PGlite sowie Live-Browser-Prüfung (Desktop + iPhone).
- **In der Sandbox nicht direkt ausführbar (`BLOCKED`)**: Nativer `docker compose up`-Start (kein Docker-Daemon im Container), echte TLS-Verbindung zu `imap.mail.me.com:993` mit realem iCloud-App-Passwort sowie LAN-Zugriff auf deinen produktiven Tower/Mac mini. Diese Punkte sind für die abschließende Live-Abnahme auf deinem Tower klar dokumentiert.

---

## 2. Prüfmatrix der 22 V0.3-Pflichtszenarien

| Szenario | Anforderung | Status | Nachweis / Bemerkung |
| --- | --- | --- | --- |
| **T01** | Systemstart & Betrieb vollständig ohne n8n (12 Automatisierungen, `/api/health`) | **PASS** | `v03.standalone.test.ts` — `standaloneWithoutN8n: true`, 12 Scheduler-Regeln initialisiert |
| **T02** | Direkter IMAP-Abruf über `imapflow` + `mailparser` | **PASS** | Gegen realen TCP-IMAP4rev1-Server inkl. `EXAMINE` (Read-Only) & `UID FETCH` |
| **T03** | Multi-Postfach & Multi-Ordner parallel (`INBOX`, `Bestellungen`, 2 Konten) | **PASS** | Paralleler `Promise.all`-Sync über zwei unabhängige IMAP-Server |
| **T04** | Wiederholter Abruf erzeugt 0 Duplikate | **PASS** | Persistenter `UID`-Cursor + `canonical_message_key` |
| **T05** | Disconnect-Recovery bei TCP-Abbruch mitten im Abruf | **PASS** | Simulierter Socket-Drop bei `FETCH`, sauberer Fehlerstatus + verlustfreie Wiederaufnahme |
| **T06** | `UIDVALIDITY`-Wechsel resettet Cursor ohne Duplikate | **PASS** | `uidValidityChanged: true`, bestehende Mails dedupliziert, nur neue Mail gespeichert |
| **T07** | Vollständiger Neustart mit persistenter DB ohne Datenverlust | **PASS** | Dateisystem-DB geschlossen & neu gestartet: Konten, Cursor, `raw_emails`, Work Orders & 12 Automatisierungen erhalten |
| **T08** | E-Mail-Eingang bei Offline-Ollama speichert verlustfrei vor der KI | **PASS** | `raw_emails` + persistenter `ollama_extract`-Job angelegt |
| **T09** | Automatische Verarbeitung nach Rückkehr von Ollama | **PASS** | Worker verarbeitet aufgestaute Jobs nach `ollama.setOnline(true)` automatisch |
| **T10** | Vollständiger Bestelllebenszyklus Bestellt → Versendet → Zugestellt ohne n8n | **PASS** | Durchgängig über IMAP → `raw_emails` → Worker → Ollama → Case Engine (`confirmed` → `shipped` → `delivered`) |
| **T11** | Direkter Vikunja-REST-Sync ohne n8n | **PASS** | Direkter `VikunjaRestClient` + Outbox-Worker gegen lokalen HTTP-Harness |
| **T12** | Fälliges Nachfassen ohne geöffneten Browser | **PASS** | Scheduler-Regel `followups_due` erzeugt selbstständig Hermes-Arbeitsauftrag |
| **T13** | Autonomer Hermes-Arbeitsauftrag mit atomarem Lease-Locking | **PASS** | Paralleles `claimNextAgentWorkOrder` vergibt Auftrag exakt einmal |
| **T14** | Direkte Telegram-Benachrichtigung ohne n8n | **PASS** | Direkter `TelegramBotClient` via Bot-API `/sendMessage` |
| **T15** | 19:00-Abendbriefing (`Europe/Berlin`) direkt über Telegram | **PASS** | Scheduler-Regel `telegram_evening_briefing` mit DST-sicherer `Europe/Berlin`-Berechnung |
| **T16** | Freigegebener SMTP-Versand über realen TCP-SMTP-Server | **PASS** | Stufe-2-Freigabe → `nodemailer` Versand erfolgreich empfangen (`sendStatus: sent`) |
| **T17** | Strenge SMTP-Blockade ohne menschliche Freigabe | **PASS** | Unfreigegebener Versand wird serverseitig mit Status `blocked` abgelehnt (0 SMTP-Nachrichten) |
| **T18** | Kanonische Deduplizierung zwischen Hermes Agent und IMAP-Connector | **PASS** | Identische `Message-ID` aus beiden Kanälen ergibt genau 1 `raw_emails`-Datensatz |
| **T19** | Minimaler 3-Container-Docker-Stack ohne n8n & ohne Redis | **PASS** (statisch) / **BLOCKED** (Live-Daemon) | `docker-compose.yml` prüft `hermes-postgres`, `hermes-cockpit`, `hermes-worker`, kein `n8nio/n8n`, kein Redis; Live-Docker-Start vor Ort auf dem Tower ausführen |
| **T20** | Mehrtägiger KI-Ausfall (12 Ticks) ohne Absturz in `dead_letter` | **PASS** | 12 aufeinanderfolgende Offline-Ticks bleiben im Status `waiting_for_service` mit `attempts === 0` und `deferredCount >= 12` |
| **T21** | AES-256-GCM mit separatem Master-Key, 0 Klartext-Leaks & Schlüsselrotation | **PASS** | Passwort in DB verschlüsselt, API-Antworten ohne Klartext, `rotateMailAccountCredentialsKey` rotiert verlustfrei von Key V1 auf Key V2 |
| **T22** | Parallele Scheduler-Instanzen verhindern Doppelausführung atomar | **PASS** | 3 parallele `runDueScheduledAutomations`-Aufrufe führen fällige Regel exakt 1× aus |

---

## 3. Weitere geprüfte Bereiche & Infrastruktur-Hinweise

- **TypeScript & Build**: `npm run lint` (`tsc --noEmit`) und `npm run build` (`vite build`) ohne Fehler.
- **V0.1 & V0.2 Regression**: Alle 11 Case-Engine-Testgruppen sowie alle 12 V0.2-Integrationsgruppen (RBAC, Optimistic Locking, Backup/Restore, 27 MCP-Tools, HTTP-503 bei DB-Ausfall, Demo-Reset-Sperre im Produktivmodus) bestehen weiterhin zu 100 %.
- **Live-Umgebung (`BLOCKED` in Sandbox)**:
  - Echtes iCloud Mail (`imap.mail.me.com:993` / `smtp.mail.me.com:587`) mit realem App-Passwort auf dem Tower testen.
  - Live-`docker compose up -d --build` gegen PostgreSQL 16 auf dem Linux-Tower ausführen.
  - LAN-Verbindungen zu Mac-mini-Ollama, Tower-Vikunja, Paperless-ngx, ImmoDock und Telegram Bot API mit produktiven `.env`-Werten abnehmen.
- **GitHub-Synchronisation & Sichtbarkeit**:
  - In der AI-Studio-Sandbox existiert kein `.git`-Verzeichnis und kein GitHub-Push-Zugang. Übertrage den aktualisierten Stand über den GitHub-Export/Sync in AI Studio in `noliflavue-ux/Tracker-Board` und stelle die Repository-Sichtbarkeit auf **Private** um.
