# Hermes Cockpit (Tracker-Board) – V0.3 (Standalone ohne n8n)

**Vollständig eigenständige, selbstgehostete Vorgangs-, Fristen-, E-Mail-, Automatisierungs-, Projekt- und Zielzentrale** – entwickelt für deinen Linux-Docker-Tower und einen lokalen Ollama-Server (Mac mini im LAN), **vollständig ohne n8n, ohne Redis und ohne verpflichtende Cloud-Abhängigkeiten**.

---

## Verbindliche Architekturprinzipien (V0.3)

* **100 % eigenständig ohne n8n**: Weder Installation noch Betrieb, E-Mail-Verarbeitung, Zeitsteuerung, Hintergrundverarbeitung oder Drittsystem-Integrationen benötigen n8n (und auch kein Node-RED, Make oder Zapier). Der historische V0.2-Beispielworkflow liegt archiviert unter `integrations/legacy-n8n-examples/`.
* **Zero Cloud Lock-in & Zero Redis**: Kein Google Cloud SQL, kein Firebase/Firestore, keine verpflichtende Google-Authentifizierung, keine verpflichtende Gemini-/Cloud-API, kein Redis.
* **Minimaler 3-Container-Docker-Stack**: `hermes-postgres` (PostgreSQL 16), `hermes-cockpit` (UI, REST-API, MCP `/mcp`) und `hermes-worker` (IMAP/SMTP, Scheduler, Job-Queue, Monitoring).
* **Integrierter IMAP- & SMTP-Connector (`imapflow`, `mailparser`, `nodemailer`)**:
  * Multi-Postfach-Unterstützung inkl. iCloud Mail (`imap.mail.me.com:993`, App-Passwörter) und beliebiger Standard-IMAP-Server.
  * Read-Only-Standard (keine Löschungen, kein Verschieben, kein `\Seen`-Mutieren).
  * Persistenter Ordner-Cursor mit `UID` & `UIDVALIDITY`-Wechsel-Schutz, dauerhafte Vor-KI-Speicherung (`raw_emails`) und kanonische Deduplizierung über IMAP-Connector, REST-API und Hermes Agent hinweg.
  * AES-256-GCM-Verschlüsselung mit separatem Master-Key (`HERMES_CREDENTIALS_KEY`) und Schlüsselrotation; Passwörter werden niemals an das Frontend ausgeliefert.
  * Freigabepflichtiger SMTP-Versand (`outbound_emails`) mit Stufe-2-Freigabe, Parameter-Hash-Prüfung und Schutz vor Doppelversand bei unklaren Netzwerkfehlern (`uncertain_manual_check`).
* **Integrierter PostgreSQL-Scheduler (`Europe/Berlin`)**: 12 eingebaute Automatisierungen mit Sommer-/Winterzeit-Unterstützung (CET/CEST), atomarem Lease-Locking (`FOR UPDATE SKIP LOCKED`), Catch-up nach Neustart und vollständiger Laufhistorie.
* **Mehrtägige KI-Ausfallresilienz (`LOCAL_ONLY`)**: Ist Ollama vorübergehend oder mehrere Tage nicht erreichbar, warten Jobs sicher im Status `waiting_for_service` ohne `max_attempts` Richtung `dead_letter` zu verbrauchen – und werden nach Rückkehr automatisch verarbeitet. Kein automatischer Cloud-Fallback.
* **Direkte native Integrationen**: Vikunja (REST + Webhook), Paperless-ngx (lesend), ImmoDock (Verknüpfung ohne Stammdaten-Duplizierung), Telegram Bot API (Benachrichtigungen, 19:00-Abendbriefing, Freigabe-Callbacks), GitHub REST API.
* **Hermes Agent**: Standard-MCP-Server (`@modelcontextprotocol/sdk`, **27 Werkzeuge**) + persistente autonome Arbeitsaufträge (`agent_work_orders`) mit atomarem Lease-Claiming.

---

## Installation auf deinem Linux-Docker-Tower (Produktivbetrieb)

### 1. Repository synchronisieren & Umgebung konfigurieren

```bash
git clone https://github.com/noliflavue-ux/Tracker-Board.git
cd Tracker-Board
cp .env.example .env
```

Bearbeite `.env` und setze mindestens:

* `POSTGRES_PASSWORD` — starkes Datenbankpasswort
* `HERMES_CREDENTIALS_KEY` — 32+ Byte Zufallsschlüssel (z. B. `openssl rand -hex 32`) für AES-256-GCM-Verschlüsselung der E-Mail-Konten
* `OLLAMA_BASE_URL` — z. B. `http://192.168.178.50:11434` (Mac mini im LAN)
* Optional für bestehende Tower-Dienste (direkt, ohne n8n): `VIKUNJA_BASE_URL`/`VIKUNJA_API_TOKEN`/`VIKUNJA_WEBHOOK_SECRET`, `PAPERLESS_BASE_URL`/`PAPERLESS_API_TOKEN`, `IMMODOCK_BASE_URL`/`IMMODOCK_API_TOKEN`, `TELEGRAM_BOT_TOKEN`/`TELEGRAM_CHAT_ID`/`TELEGRAM_WEBHOOK_SECRET`, `GITHUB_TOKEN`, `HERMES_AGENT_TOKEN`

### 2. Minimalen 3-Container-Stack starten

```bash
docker compose up -d --build
```

Damit laufen exakt drei Dienste:
1. `hermes-postgres` (PostgreSQL 16 mit persistentem Volume `hermes_postgres_data`)
2. `hermes-cockpit` (Web-UI, REST-API & MCP-Server auf Port `3000`, `EMBEDDED_WORKER=false`)
3. `hermes-worker` (IMAP IDLE + Polling, PostgreSQL-Scheduler `Europe/Berlin`, Job-Queue, 7-Kategorien-Monitoring)

E-Mail-Konten (z. B. iCloud Mail mit App-Passwort) richtest du anschließend direkt im Cockpit unter **Einstellungen → E-Mail-Konten** ein und testest die Verbindung per Klick.

---

## Lokale Entwicklung & Tests

```bash
npm install
npm run dev              # Startet lokal auf Port 3000 (mit PGlite-Entwicklungsadapter oder DATABASE_URL)
npm run worker           # Startet eigenständigen Worker-Prozess
npm run lint             # TypeScript-Prüfung (tsc --noEmit)
npm run build            # Produktions-Frontend-Build (dist/)
npm run test             # Case-Engine Unit-Tests
npm run test:integration # V0.2 Integrations- & E2E-Tests
npm run test:v03         # 22 V0.3 Standalone-Szenarien (ohne n8n)
npm run test:all         # Alle 32 Testgruppen gemeinsam
```

Isolierter Docker-Entwicklungsstack (Ports `3001` / `5433`, separates Volume):

```bash
docker compose -f docker-compose.dev.yml up --build
```

---

## Aktueller Prüfstand (Ehrlich dokumentiert)

* **Vollständig automatisiert verifiziert (`32/32` Testgruppen grün)**: Alle 22 V0.3-Standalone-Szenarien (echter lokaler TCP-IMAP- & TCP-SMTP-Server, Multi-Postfach, Disconnect-Recovery, `UIDVALIDITY`-Reset, mehrtägiger Ollama-Ausfall ohne Dead-Letter, Bestelllebenszyklus, direkter Vikunja-Sync, Hintergrund-Nachfassen, Hermes-Arbeitsaufträge, Telegram 19:00-Briefing, SMTP-Freigabe & Blockade, kanonische Agent/IMAP-Deduplizierung, AES-256-GCM + Schlüsselrotation, paralleler Scheduler-Lock), alle V0.2-Integrations- & RBAC-Tests sowie alle Case-Engine-Tests.
* **Vor Ort auf dem Tower noch live abzunehmen** (in der isolierten Entwicklungs-Sandbox ohne Docker-Daemon und ohne LAN-Zugriff nicht direkt testbar): `docker compose up` auf echtem Docker-Host sowie Live-Test gegen echtes iCloud Mail, deinen Mac-mini-Ollama, Tower-Vikunja, Paperless-ngx, ImmoDock und Telegram.

Siehe vollständigen Prüfbericht mit `PASS`-/`BLOCKED`-Matrix in [`docs/V03_TECHNICAL_AUDIT.md`](docs/V03_TECHNICAL_AUDIT.md).
