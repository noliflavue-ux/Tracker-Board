# Hermes Cockpit — Technische Architektur (V0.3 Standalone ohne n8n)

## 1. Strategisches Architekturprinzip

Hermes Cockpit V0.3 arbeitet **vollständig eigenständig ohne n8n**, ohne Redis und ohne verpflichtende Cloud-Dienste. Der produktive Tower-Stack besteht aus exakt drei Docker-Containern:

1. **`hermes-postgres` (PostgreSQL 16)**: Einzige dauerhafte Datenquelle (Cases, Events, Approvals, Jobs, Outbox, Mail-Konten, IMAP-Cursor, Raw-E-Mails, Outbound-E-Mails, 12 Scheduler-Regeln, Ausführungsprotokolle, autonome Hermes-Arbeitsaufträge, Auth/RBAC).
2. **`hermes-cockpit` (Express + React SPA + Standard-MCP `/mcp`)**: Web-Oberfläche, authentifizierte REST-API und Standard-MCP-Server (`@modelcontextprotocol/sdk`, 27 Werkzeuge).
3. **`hermes-worker` (`worker.ts`)**: Eigenständiger Hintergrundprozess für persistente Job-Verarbeitung (`ollama_extract`, `vikunja_sync`, `imap_sync`, `smtp_send`), IMAP-IDLE-Überwachung, PostgreSQL-Scheduler (`Europe/Berlin`) und 7-Kategorien-Monitoring ohne offenen Browser.

---

## 2. Kernkomponenten

### 2.1 Integrierter IMAP- & SMTP-Connector (`src/server/mail/`)
- **Bibliotheken**: `imapflow`, `mailparser`, `nodemailer`.
- **IMAP-Synchronisation (`imapConnector.ts`)**:
  - Unterstützt iCloud Mail (`imap.mail.me.com:993`, App-Passwort) und beliebige Standard-IMAP-Postfächer parallel.
  - Read-Only-Standard (`readOnlyMode: true`): Keine Löschungen, keine Verschiebungen, kein Verändern von `\Seen`-Flags.
  - Persistenter Ordner-Cursor (`mail_folder_cursors`) mit `UID` und `UIDVALIDITY`. Ein `UIDVALIDITY`-Wechsel setzt `last_uid` sauber zurück und re-scannt ohne Duplikate.
  - Vor jeder KI-Verarbeitung wird jede Nachricht idempotent in `raw_emails` gesichert (`canonical_message_key` aus normalisierter RFC `Message-ID` oder deterministischem SHA-256-Inhalts-Hash). Dadurch entstehen auch bei Überschneidungen zwischen IMAP-Connector, REST-API und Hermes Agent **0 Duplikate**.
  - IMAP IDLE mit automatischer Wiederverbindung + periodischem Polling-Fallback über den Scheduler.
- **Zugangsdaten-Sicherheit (`crypto.ts`)**:
  - AES-256-GCM mit separatem serverseitigem Master-Key (`HERMES_CREDENTIALS_KEY`), Unterstützung für unterbrechungsfreie Schlüsselrotation (`HERMES_CREDENTIALS_KEY_PREVIOUS` + `POST /api/mail/accounts/rotate-key`) oder serverseitige `.env`-Secret-Referenzen (`secretEnvRef`).
  - Passwörter werden niemals an den Client zurückgegeben (`stripMailAccountSecrets`).
- **Freigabepflichtiger SMTP-Versand (`smtpConnector.ts`)**:
  - Entwürfe landen in `outbound_emails` mit kryptografischem `parameter_hash` und zugehöriger Stufe-2-Freigabe (`approvals`).
  - Versand ohne genehmigte Freigabe oder bei manipulierten Parametern wird strikt blockiert (`blocked`).
  - Bei mehrdeutigem Netzwerkfehler während der SMTP-Übertragung wechselt der Auftrag auf `uncertain_manual_check` und wird **niemals** blind erneut versendet.

### 2.2 Integrierter PostgreSQL-Scheduler (`src/server/scheduler.ts`)
- Zeitzonen- & Sommerzeit-bewusst (`Europe/Berlin` CET/CEST via `Intl.DateTimeFormat`).
- Kein Redis, kein externes Cron-Tool: Atomares Claiming über PostgreSQL (`FOR UPDATE SKIP LOCKED` / Lease-Spalten) verhindert Doppelausführungen auch bei mehreren Worker-Instanzen.
- Catch-up für verpasste Läufe (z. B. nach Server-Neustart) und vollständige Laufhistorie (`automation_runs`).
- **12 integrierte Automatisierungen**:
  1. `mail_sync` — Postfächer per IMAP synchronisieren (Intervall)
  2. `orders_monitor` — Bestellungen & Lieferverzögerungen überwachen
  3. `returns_monitor` — Retouren & ausstehende Erstattungen überwachen
  4. `invoices_monitor` — Rechnungen & Zahlungsfristen prüfen
  5. `followups_due` — Fälliges Nachfassen prüfen & Hermes-Arbeitsaufträge anlegen
  6. `vikunja_sync` — Offene Vikunja-Outbox-Aufgaben synchronisieren
  7. `paperless_match` — Paperless-ngx-Dokumente lesend zuordnen
  8. `projects_progress` — Projektfortschritt & GitHub-Status prüfen
  9. `goals_evaluate` — Periodische Zielbewertung berechnen
  10. `telegram_evening_briefing` — Tägliches 19:00-Abendbriefing (`Europe/Berlin`) per Telegram
  11. `backup_monitor` — Backup-Aktualität überwachen
  12. `system_health_check` — PostgreSQL, wartende KI-Aufträge & freigegebene SMTP-Queue prüfen

### 2.3 KI-Ausfallresilienz (`src/server/worker.ts`, `src/db/repository.ts`)
- Ist der lokale Ollama-Server (Mac mini im LAN) vorübergehend oder mehrtägig nicht erreichbar, verschiebt der Worker `ollama_extract`-Jobs in den Status **`waiting_for_service`** (`deferred_count++`), **ohne** `attempts` gegen `max_attempts` zu verbrauchen und ohne Absturz in `dead_letter`.
- Sobald Ollama wieder erreichbar ist, verarbeitet der Worker die aufgestauten E-Mails automatisch und vollständig verlustfrei. Es gibt **keinen** automatischen Cloud-Fallback unter `LOCAL_ONLY`.

### 2.4 Direkte native Integrationen (`src/server/providers/`)
- **Vikunja (`vikunjaProvider.ts`)**: Direkter REST-Client + authentifizierter Webhook (`/api/webhooks/vikunja`) mit Schutz manueller Titeländerungen.
- **Paperless-ngx (`paperlessProvider.ts`)**: Lesender REST-Client für Dokumentensuche, Metadaten und Fallverknüpfung.
- **ImmoDock (`immodockProvider.ts`)**: Direkte Verknüpfung von Immobilienvorgängen ohne Duplizierung der ImmoDock-Stammdaten.
- **Telegram (`telegramProvider.ts`)**: Direkte Bot-API für Benachrichtigungen, 19:00-Abendbriefing, Wochenzusammenfassung und authentifizierte Freigabe-Callbacks (`/api/webhooks/telegram`).
- **GitHub (`githubProvider.ts`)**: Direkte REST-API für Repository-Status, letzte Commits und Releases in Software-Projekten.

### 2.5 Hermes Agent: 27 MCP-Werkzeuge & Autonome Arbeitsaufträge (`src/mcp/`, `src/server/workOrders.ts`)
- Standard-MCP-Server (`@modelcontextprotocol/sdk`) über Streamable HTTP (`/mcp`) und `stdio`.
- Persistente `agent_work_orders` mit atomarem Lease-Locking (`claimNextAgentWorkOrder`), Berechtigungsumfang (`readonly`, `tier1_only`, `tier2_with_approval`), Belegnachweisen (`evidence_json`) und Freigabeverknüpfung.

---

## 3. Datenbank-Migrationen & Betriebsmodi

- **Migrationen**: `drizzle/0000_initial.sql` (V0.2 Basisschema) + `drizzle/0001_v03_standalone_mail_scheduler_workorders.sql` (V0.3 Mail, Scheduler, Work Orders, `waiting_for_service`).
- **Produktivmodus (`NODE_ENV=production`)**: Startet ausschließlich mit echter PostgreSQL-`DATABASE_URL`. PGlite-Fallback, Demo-Reset und Test-Endpunkte sind technisch gesperrt.
- **Entwicklungsadapter**: Außerhalb von `production` erlaubt `PGlite` (explizit in UI & `/api/health` als Entwicklungsadapter markiert) die lokale Vorschau und automatisierte Tests ohne Docker-Daemon.
