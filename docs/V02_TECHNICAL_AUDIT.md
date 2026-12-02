# Hermes Cockpit – V0.2 Technischer Prüfbericht (Hardening & Echte Integrationen)

- **Version:** `0.2.0`
- **Basis-Stand auf GitHub:** `b52b494cd7435e9f1e57096d3233144756c9dfdb` (`https://github.com/noliflavue-ux/Tracker-Board`)
- **Architekturprinzip:** 100 % selbst gehostet (Tower + Docker + PostgreSQL 16 + lokaler Ollama-Server im LAN). **Kein** Google Cloud SQL, **kein** Firebase/Firestore, **keine** verpflichtende Google-Authentifizierung, **keine** verpflichtende Gemini-API.

---

## 1. Umgesetzte V0.2-Kernkomponenten

| Bereich | Dateien | Status |
|---|---|---|
| **PostgreSQL 16 + Drizzle ORM** | `drizzle.config.ts`, `src/db/schema.ts`, `drizzle/0000_initial.sql`, `src/db/client.ts`, `src/db/repository.ts`, `src/db/migrate.ts` | **Umgesetzt** – 19 normalisierte Tabellen, Fremdschlüssel, `CHECK`-Constraints, eindeutige Idempotenzschlüssel, SQL-`FOR UPDATE`-Optimistic-Locking, transaktionale Outbox, validierter Legacy-JSON-Importer. Entwicklungsadapter (`@electric-sql/pglite`) ist explizit als nicht produktiv gekennzeichnet und verweigert den Start bei `NODE_ENV=production` ohne echte `DATABASE_URL`. |
| **Authentifizierung, RBAC & Eingabevalidierung** | `src/server/auth.ts`, `src/server/validation.ts`, `src/components/AuthGate.tsx` | **Umgesetzt** – `scrypt` + `timingSafeEqual`, 5 Rollen (`admin`, `user`, `hermes_agent`, `n8n_service`, `readonly_integration`), atomarer First-Run-Admin-Setup (inkl. `HERMES_ADMIN_PASSWORD`-Unterstützung), serverseitig abgeleiteter Actor (`deriveEngineActor`), vollständige Zod-Validierung aller REST- und MCP-Payloads, SSRF-geschützte URL-Validierung, Demo-Reset im Produktivmodus deaktiviert. |
| **Persistente Auftragswarteschlange & Worker** | `src/server/worker.ts`, `worker.ts`, `src/db/repository.ts`, `src/server/monitor.ts` | **Umgesetzt** – Vollständige persistente Job-Payloads, atomares Claiming mit Lease-Dauer (`locked_until`), Rückholung abgelaufener Leases, exponentielles Backoff, Dead-Letter-Queue (`dead_letter`), Ausführungsnachweis (`execution_proof`), echter Retry statt Fake-Completion, Hintergrund-Monitoring für 7 Problemkategorien ohne Browser und ohne KI. |
| **Echte lokale Ollama-Anbindung** | `src/server/providers/ollamaProvider.ts`, `src/server/createApp.ts` | **Umgesetzt** – Reale HTTP-Aufrufe gegen `/api/tags` und `/api/chat` (`format: "json"`), konfigurierbare `OLLAMA_BASE_URL`, Stage-1-/Stage-2-Modelle, Timeout-/Retry-Handling, Zod-Validierung der strukturierten Antwort, `LOCAL_ONLY` ohne automatischen Cloud-Fallback. |
| **Echte Vikunja-REST-Integration & Webhook** | `src/server/providers/vikunjaProvider.ts`, `src/server/createApp.ts` | **Umgesetzt** – Reale Aufrufe gegen `/api/v1/info`, `/api/v1/projects`, `PUT /api/v1/projects/:id/tasks`, `POST /api/v1/tasks/:id`, Schutz manueller Titeländerungen, idempotenter Webhook mit `X-Hermes-Webhook-Secret` und Dedup-Tabelle. |
| **n8n-E-Mail-Ingestion** | `integrations/n8n/hermes-email-ingest-workflow.json`, `POST /api/ingest/email` | **Umgesetzt** – Importierbarer n8n-IMAP-Workflow, abgesicherter Service-Token-Endpunkt (`n8n_service`), Idempotenz über `messageId`. |
| **Standardkonformer MCP-Server** | `src/mcp/mcpServer.ts`, `src/mcp/stdio.ts`, `POST /mcp` | **Umgesetzt** – Offizielles `@modelcontextprotocol/sdk` mit 21 typisierten Tools, Streamable HTTP (`/mcp`) und `stdio`-Transport, RBAC- und Stufenprüfung (Tier 1/2/3). |
| **Case-Engine-Korrekturen** | `src/engine/caseEngine.ts`, `src/engine/emailPipeline.ts`, `src/engine/types.ts` | **Umgesetzt** – Vereinheitlichte `decideAiProposal`-Zustandsübergänge über `advanceCaseWorkflow`, Mehrfachpflichten-Erkennung (mehrere Fristen pro Nachricht), zeitgleiche Bestellmail-Deduplizierung, ehrliche Modell-Attribution, konsistente Tier-1-Aktionsschlüssel für alle MCP-Tools. |
| **Frontend (Apple Design + iPhone)** | `src/services/api.ts`, `src/components/AuthGate.tsx`, `src/components/OperationsAndSettingsView.tsx`, `src/App.tsx` | **Umgesetzt** – Auth-Token ausschließlich im Arbeitsspeicher (kein `localStorage`/`sessionStorage`), keine externen API-Token-Eingabefelder im Browser, schreibgeschützte `.env`-Statusanzeige, Live-Tests für Ollama/Vikunja, RBAC-Benutzer- & Token-Verwaltung für Admins. |
| **Docker-Stack für Tower** | `Dockerfile`, `docker-compose.yml`, `docker-compose.dev.yml`, `.env.example`, `.gitignore`, `README.md` | **Umgesetzt** – PostgreSQL 16 + App + dedizierter Worker + persistente Volumes + Healthchecks; optionale Verbindung zu bestehenden Tower-Containern (Vikunja, n8n, Paperless-ngx, ImmoDock) und Mac mini Ollama. |

---

## 2. Automatisierte Build-, Typ-, Sicherheits- und Funktionstests

| Prüfung | Befehl | Ergebnis | Details |
|---|---|---|---|
| **TypeScript-Typprüfung** | `npm run lint` (`tsc --noEmit`) | **PASS** | 0 Fehler, Exit-Code 0 |
| **Produktions-Build** | `npm run build` (`vite build`) | **PASS** | Bundle erfolgreich erzeugt |
| **Gesamte Testsuite** | `npm run test:all` | **PASS (23/23)** | 11 Case-Engine-Domain-Tests + 12 V0.2-Integrations-/E2E-Testgruppen (`src/engine/caseEngine.test.ts` + `src/tests/v02.integration.test.ts`), 0 Fehler |
| **Browser-Prüfung (Desktop + iPhone)** | `playwright-cli` auf `http://localhost:3000` | **PASS** | 1440×900 & 390×844 geprüft: AuthGate, First-Run-Admin-Setup, CockpitDashboard, SettingsView. **0 Konsolenfehler, 0 Warnungen**. |
| **Abhängigkeits-Audit** | `bun audit --audit-level=moderate` | **PASS (Prod) / 1 Dev-Hinweis** | 0 Produktions-Schwachstellen; 1 moderate transitive Dev-Abhängigkeit (`esbuild <=0.24.2` innerhalb von `drizzle-kit`, nur Build/CLI-Tooling). |
| **Datenschutz-/Hygieneprüfung** | Dateisystem- & Code-Check | **PASS** | Keine echten Secrets, keine `.env`, keine Dateien unter `public/assets/aistudio/`, keine Browser-Persistenz von Tokens. |

---

## 3. Prüfmatrix der 24 praktischen Tests (T01–T24)

> **Transparenz-Hinweis zur Testumgebung:** In der Google-AI-Studio-Sandbox stehen weder ein Docker-Daemon noch ein nativer PostgreSQL-Server noch eine Netzwerkroute in das private LAN (Tower / Mac mini) zur Verfügung. Alle API-, SQL-, Transaktions-, Worker-, MCP-, Ollama- und Vikunja-Tests wurden daher **real** gegen die Express-App, die PGlite-PostgreSQL-16-Engine, echte lokale HTTP-Testserver für Ollama/Vikunja sowie den offiziellen `@modelcontextprotocol/sdk`-Client ausgeführt. Tests, die den physischen Tower-Docker-Daemon oder reale LAN-Dienste erfordern, sind ausdrücklich als **BLOCKED** ausgewiesen.

| Nr. | Prüfszenario | Status (Sandbox) | Nachweis / Bemerkung |
|---|---|---|---|
| **T01** | PostgreSQL-Migrationen frisch ausführen & Produktiv-Guard gegen PGlite | **PASS (PGlite / PG16-SQL)** | `src/tests/v02.integration.test.ts` (`T01`): `drizzle/0000_initial.sql` läuft fehlerfrei durch; `NODE_ENV=production` ohne `DATABASE_URL` bricht mit Fehler ab. Gegen nativen PostgreSQL-16-Docker-Container auf dem Tower noch ausstehend (`docker compose up`). |
| **T02** | Validierter Legacy-JSON-Import in PostgreSQL | **PASS** | `T02`: Importiert validiertes Alt-JSON transaktional in normalisierte Tabellen; ungültige Struktur wird abgewiesen. |
| **T03** | Authentifizierung (HTTP 401 ohne Token) | **PASS** | `T03/T04/T05`: Unauthentifizierte Anfragen an geschützte API- und MCP-Endpunkte liefern `401`. |
| **T04** | RBAC für alle 5 Rollen & serverseitig abgeleiteter Actor | **PASS** | `T03/T04/T05`: Alle 5 Rollen (`admin`, `user`, `hermes_agent`, `n8n_service`, `readonly_integration`) verifiziert; Client-seitiges Actor-Spoofing wird ignoriert. |
| **T05** | Demo-Reset im Produktivmodus deaktiviert | **PASS** | `T03/T04/T05`: `POST /api/demo/reset` wird bei `NODE_ENV=production` bzw. `HERMES_DATA_MODE=production` mit `403` gesperrt. |
| **T06** | Transaktionaler Bestell-Lebenszyklus & Optimistic Locking | **PASS** | `T06–T10`: Bestellung anlegen, bestätigen, versenden, zustellen; veraltete `version` führt zu HTTP `409 Conflict`. |
| **T07** | `decideAiProposal`-Regressionsschutz (verspätete Mail) | **PASS** | `T06–T10`: Ältere Versandmail setzt `delivered` nicht zurück, protokolliert `late_event_ignored`; erneute Entscheidung liefert `409`. |
| **T08** | Gleichzeitige Bestell-E-Mails & Idempotenz | **PASS** | `T06–T10`: Parallele Verarbeitung gleicher Bestellnummer erzeugt keinen doppelten Vorgang; Trackingnummern werden sauber zusammengeführt. |
| **T09** | Mehrfachpflichten / mehrere Fristen pro Nachricht | **PASS** | `T06–T10`: Mehrere erkannte Pflichttermine aus einer Nachricht legen separate nachvollziehbare Fristen an. |
| **T10** | Verknüpfte Retoure & Erstattungs-Gate | **PASS** | `T06–T10`: Retoure (`registered` → `sent_back` → `received_by_merchant` → `refund_confirmed`); bloße Ankündigung schließt den Vorgang nicht ab. |
| **T11** | Ollama Live-Aufruf (`/api/tags` & `/api/chat`) | **PASS (Lokaler HTTP-Server) / BLOCKED (Mac mini LAN)** | `T11–T15`: Reale HTTP-Kommunikation inkl. Modell-Konfiguration und JSON-Extraktion gegen lokalen HTTP-Testserver verifiziert. Reale LAN-Verbindung zum Mac mini muss auf dem Tower getestet werden. |
| **T12** | Ollama Offline → Persistente Queue → Online-Ausführung durch Worker | **PASS (Lokaler HTTP-Server)** | `T11–T15`: Bei Offline-Ollama landet vollständige Payload in `processing_jobs`; nach Reaktivierung verarbeitet der Worker den Job real inkl. `execution_proof`. |
| **T13** | Backoff, Retry & Dead-Letter-Queue (DLQ) | **PASS** | `T11–T15`: Wiederholte Fehler erhöhen `attempts`, setzen Backoff und verschieben nach Max-Versuchen in `dead_letter`. |
| **T14** | Halluzinations- & Invalid-JSON-Schutz | **PASS** | `T11–T15`: Unbelegte Bestellnummern und defektes JSON werden abgefangen (`manual_review` / `ungrounded_value` / `invalid_json`). |
| **T15** | n8n-Ingestion & Message-ID-Idempotenz | **PASS (API) / BLOCKED (Live-n8n)** | `T11–T15`: `POST /api/ingest/email` mit `n8n_service`-Token dedupliziert identische `messageId`. Import in reale Tower-n8n-Instanz steht dort aus. |
| **T16** | Vikunja REST-Synchronisation & manueller Titelschutz | **PASS (Lokaler HTTP-Server) / BLOCKED (Live-Vikunja)** | `T16/T17`: Reale REST-Aufrufe (`PUT /projects/:id/tasks`, `POST /tasks/:id`), manuell geänderter Titel bleibt geschützt. Live-Test gegen Tower-Vikunja folgt auf dem Tower. |
| **T17** | Idempotenter Vikunja-Webhook | **PASS (API) / BLOCKED (Live-Vikunja)** | `T16/T17`: Doppelter Webhook mit identischer Delivery-ID wird idempotent verarbeitet; falsches Secret wird mit `401` abgewiesen. |
| **T18** | Standard-MCP-Server mit echtem MCP-SDK-Client | **PASS** | `T18`: Offizieller `@modelcontextprotocol/sdk`-Client über Streamable HTTP (`/mcp`) – Tool-Discovery (21 Tools), Lesen, Tier-1-Schreiben, Tier-2-Freigabepflicht, Tier-3-Sperre geprüft. |
| **T19** | Fristenüberwachung ohne KI | **PASS** | `T19/T20`: Abgelaufene Fristen werden bei deaktivierter KI zuverlässig als überfällig erkannt. |
| **T20** | Hintergrund-Monitoring ohne Browser & ohne KI | **PASS** | `T19/T20`: `runBackgroundMonitorSweep` erkennt alle 7 Problemkategorien rein serverseitig. |
| **T21** | Sichtbarer Datenbankfehler (HTTP 503, kein Demo-Fallback) | **PASS** | `T21`: Bei getrenntem/fehlerhaftem DB-Adapter liefert der Server sauber `503` und erzeugt niemals stillschweigend Demo-Daten. |
| **T22** | Backup & Restore in getrennter Datenbankinstanz | **PASS** | `T22`: Vollständiger Export und validierter Restore in zweite, isolierte DB-Instanz erfolgreich verifiziert. |
| **T23** | Server- & Worker-Neustart mit Dateisystem-Persistenz | **PASS** | `T23`: Nach vollständigem Schließen und Neuöffnen auf persistenter Dateisystem-DB bleiben Vorgänge, Jobs, Benutzer und Historie vollständig erhalten. |
| **T24** | Docker-Compose-Stack (`postgres` + `app` + `worker`) | **PASS (Statisch) / BLOCKED (Live-Docker)** | `T24`: Statische Prüfung von `Dockerfile`, `docker-compose.yml`, Volumes, Healthchecks und Env-Konfiguration bestanden. Live-`docker compose up -d` ist in dieser Sandbox wegen fehlendem Docker-Daemon **BLOCKED** und muss auf dem Tower ausgeführt werden. |

---

## 4. Bewusste Abgrenzung: Was läuft vs. was auf dem Tower noch geprüft werden muss

### Vollständig implementiert & verifiziert
- Serverseitige PostgreSQL-/Drizzle-Datenhaltung (Schema, SQL-Migrationen, Transaktionen, Optimistic Locking, Outbox, Backup/Restore).
- Serverseitige RBAC-Authentifizierung für 5 Rollen, sichere Passworthashes, Service-Tokens, serverseitig abgeleiteter Actor.
- Persistente Auftragswarteschlange mit Worker-Prozess, Lease-Recovery, Backoff, DLQ und Ausführungsnachweis.
- Reale HTTP-Clients für Ollama und Vikunja sowie standardkonformer MCP-Server (`@modelcontextprotocol/sdk`).
- Vollständige Trennung von Entwicklungs- und Produktionsdaten; null Cloud-Lock-in.

### Auf dem Zielsystem (Tower + Mac mini) noch praktisch abzunehmen
1. `docker compose up -d --build` gegen den echten PostgreSQL-16-Container ausführen und Migration + Healthchecks (`/api/health`) bestätigen.
2. `.env` auf dem Tower mit echten LAN-URLs und Secrets befüllen (`DATABASE_URL`, `OLLAMA_BASE_URL`, `VIKUNJA_BASE_URL`, `VIKUNJA_API_TOKEN`, `VIKUNJA_WEBHOOK_SECRET`, `HERMES_ADMIN_PASSWORD`).
3. Live-Verbindungstests in **Einstellungen → LLM-Verbindung & Endpunkte** gegen den Mac mini Ollama-Server und den Tower-Vikunja-Server ausführen.
4. `integrations/n8n/hermes-email-ingest-workflow.json` in die Tower-n8n-Instanz importieren und Service-Token hinterlegen.
5. **Sicherheitsempfehlung GitHub:** Das Repository `https://github.com/noliflavue-ux/Tracker-Board` ist derzeit **öffentlich** (`private: false`). Es wird dringend empfohlen, das Repository auf **Privat** umzustellen, bevor weitere produktive Konfigurationen oder produktionsnahe Anpassungen gepusht werden.
