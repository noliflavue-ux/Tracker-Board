# Hermes Cockpit – Roadmap

## Abgeschlossen

### V0.1 – Fachlicher Kern & Cockpit-Oberfläche
- Deterministische Case Engine & versionierte Workflow Engine (Module A–I: Bestellungen, Retouren, Rechnungen, Familie & Schule, Haus & Energie, Immobilien, Verträge, IT & Technik, Allgemein).
- 3-Stufen-Sicherheitsmodell, Parameter-Hashes, Prompt-Injection-Firewall, Shadow Mode, Projekt- & Zielsystem, Abendbriefing.
- Responsive Apple-Design React-Oberfläche (Desktop & iPhone).

### V0.2 – Technische Härtung & PostgreSQL
- Echte PostgreSQL-16-Anbindung mit Drizzle ORM, versionierten SQL-Migrationen, Transaktionen, Optimistic Locking, transaktionaler Outbox und Backup/Restore.
- Serverseitige Authentifizierung & 5-Rollen-RBAC (`admin`, `user`, `hermes_agent`, `n8n_service`, `readonly_integration`).
- Persistente Job-Queue + autonomer Background Worker (`worker.ts`), echte Ollama-HTTP-Anbindung (`LOCAL_ONLY`), Vikunja REST-API + Webhook, Standard-MCP-Server (`@modelcontextprotocol/sdk`).

### V0.3 – Vollständig eigenständige Architektur ohne n8n (Aktuell)
- **Null n8n-Abhängigkeit**: Legacy-n8n-Workflow nach `integrations/legacy-n8n-examples/` archiviert; minimaler 3-Container-Docker-Stack (`hermes-postgres`, `hermes-cockpit`, `hermes-worker`) ohne n8n und ohne Redis.
- **Integrierter IMAP- & SMTP-Connector**: `imapflow` + `mailparser` + `nodemailer`, Multi-Postfach (iCloud + Standard-IMAP), Read-Only-Standard, `UID`/`UIDVALIDITY`-Cursor, dauerhafte Vor-KI-Speicherung (`raw_emails`), kanonische kanalübergreifende Deduplizierung, AES-256-GCM-Verschlüsselung mit separatem `HERMES_CREDENTIALS_KEY` & Schlüsselrotation, freigabepflichtiger SMTP-Versand mit `uncertain_manual_check`-Schutz.
- **Integrierter PostgreSQL-Scheduler (`Europe/Berlin`)**: 12 eingebaute Automatisierungen mit atomarem Lease-Locking, Catch-up und Laufhistorie.
- **Mehrtägige KI-Ausfallresilienz**: `waiting_for_service`-Status ohne `dead_letter`-Verbrauch bei Ollama-Ausfall.
- **Direkte native Integrationen**: Vikunja, Paperless-ngx (lesend), ImmoDock (Verknüpfung), Telegram Bot API (inkl. 19:00-Abendbriefing & Freigabe-Callbacks), GitHub REST API.
- **Autonome Hermes-Arbeitsaufträge**: Persistente `agent_work_orders` + 27 MCP-Werkzeuge.
- **Neue UI-Module**: Navigation „Automatisierungen“, „E-Mail-Konten“ in Einstellungen, autonome Arbeitsaufträge unter „Hermes-Aktivitäten“.

## Nächste Schritte (Produktiv-Inbetriebnahme auf deinem Tower)

### V0.4 – Live-Abnahme & Tower-Betrieb
- Repository auf GitHub synchronisieren und Sichtbarkeit auf **Private** umstellen.
- `docker compose up -d --build` auf dem Linux-Tower mit echtem PostgreSQL-Volume starten.
- Produktive Zugangsdaten (`.env` mit `POSTGRES_PASSWORD`, `HERMES_CREDENTIALS_KEY`, iCloud-App-Passwort, Mac-mini-`OLLAMA_BASE_URL`, Vikunja/Paperless/ImmoDock/Telegram-Tokens) einrichten und im Shadow Mode 7 Tage verifizieren.
- Optional: Automatisiertes Off-Box-`pg_dump`-Backup (z. B. verschlüsselt auf NAS) an den `backup_monitor` anbinden.
