# Hermes Cockpit (Tracker-Board) – V0.2

**Selbstgehostete, lokal betriebene Vorgangs-, Fristen-, Projekt- und Zielzentrale (Case Engine + Workflow Engine + Standard-MCP + Background Worker)** – konzipiert für einen eigenen Linux-Docker-Tower und einen lokalen Ollama-Server (Mac mini im LAN), **vollständig ohne verpflichtende Cloud-Abhängigkeiten**.

---

## Verbindliche Architekturprinzipien (V0.2)

* **Zero Cloud Lock-in**: Kein Google Cloud SQL, kein Firebase/Firestore, keine verpflichtende Google-Authentifizierung, keine verpflichtende Gemini-/Cloud-API.
* **Standard PostgreSQL 16 + Drizzle ORM**: Versionierte SQL-Migrationen (`drizzle/0000_initial.sql`), Transaktionen, Fremdschlüssel, Constraints, Optimistic Locking (`SELECT ... FOR UPDATE`), eindeutige Idempotenzschlüssel, transaktionale Outbox (`outbox_events`) und unveränderliches Audit-Protokoll.
* **Klar getrennter Entwicklungsadapter**: Außerhalb von `NODE_ENV=production` steht bei ungesetzter `DATABASE_URL` ein explizit gekennzeichneter `PGlite`-Entwicklungsadapter zur Verfügung. Im Produktivbetrieb (`NODE_ENV=production`) verweigert der Server den Start, wenn keine echte `DATABASE_URL` gesetzt ist.
* **Serverseitige Authentifizierung & RBAC**: Sämtliche REST-, Ingest- und MCP-Endpunkte sind geschützt. Fünf Rollen: `admin`, `user`, `hermes_agent`, `n8n_service`, `readonly_integration`. Der Akteur jeder Aktion wird immer aus der authentifizierten Identität abgeleitet.
* **Local-First KI (`LOCAL_ONLY`)**: Echte Ollama-HTTP-Anbindung (`/api/tags`, `/api/chat` mit `format: "json"`, Zod-Validierung, Timeouts, Retries). Bei Ausfall von Ollama werden E-Mails mit vollständigem Payload persistent in PostgreSQL (`jobs`) gepuffert – **kein automatischer Cloud-Fallback**.
* **Echte Integrationen**:
  * **Vikunja REST-API** (`/api/v1/info`, `/api/v1/projects`, `PUT /api/v1/projects/:id/tasks`, `POST /api/v1/tasks/:id`) + authentifizierter, idempotenter Webhook-Empfänger (`/api/webhooks/vikunja`) mit Schutz manueller Titeländerungen.
  * **Standard-MCP-Server (`@modelcontextprotocol/sdk`)**: 21 Werkzeuge über Streamable HTTP (`/mcp`) und `stdio` (`npm run mcp:stdio`) – alle laufen durch dieselbe Case Engine & Sicherheitsstufen (Stufe 1–3).
  * **n8n E-Mail-Ingest**: Authentifizierter, idempotenter Endpunkt `POST /api/ingest/email` + importierbarer Workflow (`integrations/n8n/hermes-email-ingest-workflow.json`).
  * **Autonomer Background Worker (`worker.ts`)**: Job-Claiming mit Leases & Stale-Lease-Recovery, exponentiellem Backoff, Dead-Letter Queue (`dead_letter`), Verarbeitungsnachweis (`result_proof_json`) und browserloser 7-Kategorien-Überwachung (`src/server/monitor.ts`).

---

## Technologie-Stack

| Schicht | Technologie |
| --- | --- |
| Frontend | React 19, TypeScript, Tailwind CSS v4, Lucide Icons, Vite 8 (Apple-Design & iPhone-optimiert) |
| Backend & API | Node.js 22, Express 4, Zod 4, TypeScript (`tsx`) |
| Datenbank | PostgreSQL 16 (`pg` + Drizzle ORM `0.45`), Entwicklungsadapter `@electric-sql/pglite` |
| MCP-Server | `@modelcontextprotocol/sdk` (Streamable HTTP `/mcp` + `stdio`) |
| Container | Docker & Docker Compose (`docker-compose.yml` Produktiv, `docker-compose.dev.yml` Entwicklung) |
| Tests | Node Test Runner (`node:test` via `tsx --test`) – Unit-, Engine- und Integrations-/E2E-Tests |

---

## Installation auf deinem Linux-Docker-Tower (Produktivbetrieb)

### 1. Repository klonen & Umgebung konfigurieren

```bash
git clone https://github.com/noliflavue-ux/Tracker-Board.git
cd Tracker-Board
cp .env.example .env
```

Bearbeite `.env` und setze mindestens:

* `POSTGRES_PASSWORD` (starkes Datenbankpasswort)
* `OLLAMA_BASE_URL` (z. B. `http://192.168.178.50:11434` für deinen Mac mini)
* Optional für bestehende Tower-Dienste: `VIKUNJA_BASE_URL`, `VIKUNJA_API_TOKEN`, `VIKUNJA_WEBHOOK_SECRET`, `N8N_SERVICE_TOKEN`, `HERMES_AGENT_TOKEN`
* Optional: `HERMES_ADMIN_PASSWORD` (alternativ legt der einmalige Ersteinrichtungs-Assistent beim ersten Öffnen den Administrator an)

### 2. Stack starten

```bash
docker compose up -d --build
```

Damit laufen drei Dienste:
1. `hermes-postgres` (PostgreSQL 16 mit persistentem Volume `hermes_postgres_data`)
2. `hermes-cockpit` (Web-UI, REST-API & MCP-Server auf Port `3000`, `EMBEDDED_WORKER=false`)
3. `hermes-worker` (Autonomer Hintergrund-Worker für `ollama_extract`, `vikunja_sync` und periodisches Fristen-Monitoring)

Vorhandene Dienste auf deinem Tower (Vikunja, n8n, Paperless-ngx, ImmoDock, Telegram, Ollama auf Mac mini) werden über `.env` angebunden und nicht doppelt gestartet.

### 3. Optional: Bestehende V0.1-JSON-Daten in PostgreSQL importieren

```bash
npm run db:migrate
npx tsx src/db/migrate.ts --import-json=/pfad/zu/hermes-state.json
```

---

## Lokale Entwicklung & Tests (ohne Produktivdaten zu berühren)

```bash
npm install
npm run dev              # Startet lokal auf Port 3000 (mit PGlite-Entwicklungsadapter oder DATABASE_URL)
npm run lint             # TypeScript-Prüfung (tsc --noEmit)
npm run build            # Produktions-Frontend-Build (dist/)
npm run test             # Case-Engine Unit-Tests
npm run test:integration # Vollständige V0.2 Integrations- & E2E-Tests
npm run test:all         # Alle Tests gemeinsam
```

Für einen isolierten Docker-Entwicklungsstack auf Port `3001` / PostgreSQL `5433`:

```bash
docker compose -f docker-compose.dev.yml up --build
```

---

## Sicherheits- & Rollenmodell (RBAC)

| Rolle | Typischer Nutzer | Erlaubte Aktionen |
| --- | --- | --- |
| `admin` | Betreiber | Vollzugriff inkl. Einstellungen, Benutzer-/Token-Verwaltung, Backup, Restore |
| `user` | Haushaltsmitglied | Vorgänge, Freigaben (Stufe 2), KI-Vorschläge, Fristen, Projekte, Ziele, Vikunja |
| `hermes_agent` | Hermes Agent / MCP | Lesen + Stufe-1-Schreibtools, Freigabeanfragen; **keine** Freigabeentscheidungen, **keine** Einstellungen, Stufe 3 technisch gesperrt |
| `n8n_service` | n8n E-Mail-/Webhook-Flows | `POST /api/ingest/email` & `POST /api/webhooks/vikunja` – kein allgemeiner Lese-/Einstellungszugriff |
| `readonly_integration` | Dashboards / Reporting | Nur lesende Endpunkte & lesende MCP-Werkzeuge |

---

## Aktueller Entwicklungsstand (Ehrlich dokumentiert)

* **Produktionsreif implementiert & durch automatisierte Tests geprüft**: PostgreSQL-Schema & Migrationen, Transaktionen & Optimistic Locking, RBAC-Authentifizierung, persistente Job-Queue + Worker + DLQ + Beweisnachweis, vereinheitlichte `decideAiProposal`-Pipeline, Ollama-HTTP-Provider, Vikunja-REST-Client & Webhook-Empfänger, Standard-MCP-Server (21 Tools via `@modelcontextprotocol/sdk`), n8n-Ingest-Endpunkt + Workflow-JSON, browserlose 7-Kategorien-Überwachung, Backup & Restore.
* **Vor Ort auf dem Tower noch live zu verifizieren** (in der Cloud-Entwicklungsumgebung nicht direkt erreichbar): `docker compose up` gegen nativen Docker-Daemon sowie Live-End-to-End-Abnahme gegen deinen echten Mac-mini-Ollama, Tower-Vikunja, Paperless-ngx und n8n.

Siehe vollständigen Prüfbericht in [`docs/V02_TECHNICAL_AUDIT.md`](docs/V02_TECHNICAL_AUDIT.md).
