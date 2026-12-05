# Archivierte n8n-Beispielvorlagen (Optional / Legacy)

Ab **Hermes Cockpit V0.3** läuft das System vollständig eigenständig **ohne n8n**.

- E-Mail-Abruf (iCloud Mail & Standard-IMAP) erfolgt direkt über den integrierten IMAP-Connector (`src/server/mail/imapConnector.ts`).
- E-Mail-Versand (mit menschlicher Freigabe) erfolgt direkt über den integrierten SMTP-Connector (`src/server/mail/smtpConnector.ts`).
- Zeitgesteuerte Automatisierungen (inkl. 19:00-Uhr-Telegram-Briefing) laufen über den integrierten PostgreSQL-Scheduler (`src/server/scheduler.ts`).
- Vikunja, Paperless-ngx, ImmoDock, Telegram, GitHub und Ollama werden direkt angebunden.

Die Datei `hermes-email-ingest-workflow.json` verbleibt ausschließlich als unverbindliches Archivbeispiel aus V0.2. Bestehende n8n-Workflows auf dem Tower werden nicht angetastet.
