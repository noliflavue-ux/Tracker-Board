# Unabhängiger Technischer Prüfbericht — Case Engine (Hermes Cockpit / Tracker-Board)

**Prüfdatum:** 02.12.2026  
**Prüfgegenstand:** Laufender Express-Server (`server.ts`, Port 3000) + Case Engine (`src/engine/*`)  
**Prüfmethode:** Live-HTTP-Tests gegen `http://localhost:3000`, vollständiger Server-Neustart (`restart_dev_server`), statische Code-Prüfung und automatisierte Unit-Tests (`npm test`).

---

## 1. Gesamturteil vorweg: Echte Geschäftslogik oder nur Frontend-Mock?

**Ergebnis:** Es existiert eine **echte, deterministische serverseitige Geschäftslogik mit Datei-Persistenz** — **kein** reines Frontend-Mockup und **kein** Browser-`localStorage` für Vorgangsdaten (`localStorage` speichert ausschließlich den Hell-/Dunkelmodus unter `hermes-theme`).

**Kritische Einschränkungen für den Produktivbetrieb:**
1. **Persistenzschicht:** Der Zustand wird serverseitig als JSON-Datei (`data/hermes-state.json`) gespeichert und überlebt echte Prozess-Neustarts, es existiert aber **noch keine relationale Datenbank (PostgreSQL/SQLite)** mit SQL-Migrationen und Transaktionen.
2. **Externe Integrationen:** Vikunja, Ollama/LLM, Paperless-ngx, ImmoDock, n8n und Telegram sind derzeit **lokale Mock-Adapter** ohne echte ausgehende HTTP-Aufrufe.
3. **Schnittstellen & Auth:** `/api/mcp/call` ist ein HTTP-JSON-Gateway auf die Case Engine (noch kein nativer `stdio`/SSE-MCP-Server). Die `/api/*`-Endpunkte besitzen aktuell keine Authentifizierungs-Middleware.

---

## 2. Praktische Testreihe (Tests 1–13)

Alle 13 Tests wurden praktisch gegen die laufende API (`http://localhost:3000`) ausgeführt. Wo die Erstprüfung Defekte aufdeckte (Tests 8 und 9), werden **sowohl der ursprüngliche Befund als auch die anschließende Behebung** transparent dokumentiert.

| # | Testfall | Bewertung | Konkreter Nachweis & Befund |
| :-: | :--- | :--- | :--- |
| **1** | Bestellung über API anlegen | **PASS** | `POST /api/cases` (`caseTypeId: "order"`, Händler `Anker`, Bestellnummer `ANK-2026-7788`) → HTTP `201`, angelegt als `H-2026-0051` (`case-h-2026-0051`), `workflowState: "ordered"`, `version: 1`. |
| **2** | Bestellbestätigung verarbeiten | **PASS** | `POST /api/ai-inbox/ingest` (`sender: "orders@anker.com"`, `ANK-2026-7788`) → eindeutig zugeordnet zu `H-2026-0051` (`proposedAction: "update_case"`, `proposed_status: "confirmed"`). Nach `POST /api/ai-inbox/:id/decide` (`accepted`) → `workflowState: "confirmed"`, `version: 2`. |
| **3** | Zugehörige Versandbestätigung verarbeiten | **PASS** | `POST /api/ai-inbox/ingest` (`messageId: "audit-msg-ship-1"`, Tracking `003404341699887766`) → zugeordnet zu `H-2026-0051`. Nach `accepted` → `workflowState: "shipped"`, `metadata.trackingNumbers: ["003404341699887766"]`, `version: 3`. |
| **4** | Dieselbe Versandbestätigung erneut verarbeiten | **PASS** | Erneuter `POST /api/ai-inbox/ingest` mit identischer `messageId: "audit-msg-ship-1"` → HTTP `200`, `result.deduplicated: true`, Begründung: *„Dublettenprüfung: Nachricht audit-msg-ship-1 wurde bereits verarbeitet.“* Kein neuer KI-Vorschlag erzeugt. |
| **5** | Prüfen, dass kein doppelter Vorgang entstand | **PASS** | Abfrage `GET /api/state`: Anzahl der Vorgänge mit Bestellnummer `ANK-2026-7788` und Typ `order` exakt `1` (`["H-2026-0051"]`). |
| **6** | Zustellbestätigung verarbeiten | **PASS** | `POST /api/ai-inbox/ingest` (Zustellung Paket `003404341699887766`) → über Sendungsnummer zu `H-2026-0051` gematcht (`proposed_status: "delivered"`). Nach `accepted` → `workflowState: "delivered"`, `version: 4`. |
| **7** | Ältere Versandbestätigung nach Zustellung | **PASS** | Eingehende ältere Versand-Mail änderte `delivered` nicht. Direkter Aufruf `POST /api/cases/case-h-2026-0051/transition` auf `shipped` → HTTP `409 Conflict` (*„Statusrückschritt von ‚Zugestellt‘ auf ‚Versendet‘ blockiert (verspätete Meldung).“*), Status blieb `delivered`, Ereignis `late_event_ignored` im Verlauf protokolliert. |
| **8** | Verknüpfte Retoure anlegen | **INITIAL: FAIL → NACH FIX: PASS** | **Erstbefund:** `POST /api/cases` legte `H-2026-0052` (`return`, `planned`) an, ignorierte aber `relatedCaseIds: ["case-h-2026-0051"]` und speicherte `relatedCaseIds: []`. **Fix umgesetzt:** `CreateCaseInput`, `createCase()` und `server.ts` übernehmen und validieren jetzt `relatedCaseIds` (inkl. `metadata.linkedOrderCaseId`) und verknüpfen Eltern- und Kindvorgang bidirektional. Re-Test & Unit-Test bestanden. |
| **9** | Erstattungsankündigung ohne voreiligen Abschluss | **WORKFLOW: PASS / MATCHING INITIAL: FAIL → NACH FIX: PASS** | **Erstbefund:** Der Workflow-Schutz funktionierte sofort: Im Zustand `refund_announced` blieb `processingStatus: "Warte auf Dritte"` und `POST .../transition` → `completed` wurde mit HTTP `409` blockiert. **Jedoch** ordnete `matchEmailToExistingCase()` eine Erstattungs-E-Mail mit `ANK-2026-7788` fälschlich der Eltern-Bestellung (`order`) statt der offenen Retoure (`return`) zu. **Fix umgesetzt:** `matchEmailToExistingCase()` priorisiert bei `return`/Erstattungsmails offene Retouren derselben Bestellnummer und desselben Händlers; `decideAiProposal()` aktualisiert `processingStatus` regelkonform ohne vorzeitigen Abschluss. Re-Test & Unit-Test bestanden. |
| **10** | Vollständiger Neustart & Persistenzprüfung | **PASS (JSON-Datei)** | Server-Prozess vollständig neu gestartet (`restart_dev_server`). Anschließendes `GET /api/state` lieferte unverändert `H-2026-0051` (`delivered`, Tracking `003404341699887766`), `H-2026-0052` sowie `processedMessageIds` inkl. `audit-msg-ship-1` aus `data/hermes-state.json`. Hinweis: Datei-Persistenz, noch keine SQL-Datenbank. |
| **11** | KI-Anbindung deaktivieren & Fristen prüfen | **PASS** | `PATCH /api/settings` mit `aiOperatingMode: "LOCAL_ONLY"`, `ollamaOnline: false`, `aiWritesEnabled: false`. Manuelles Anlegen eines Rechnungs-Vorgangs mit abgelaufener Frist → HTTP `201`, `isOverdue: true` erkannt; manueller Statusübergang `in_review` → HTTP `200`; eingehende E-Mail wurde ohne Cloud-Fallback offline gepuffert (`queuedOffline: true`, Job in Warteschlange). |
| **12** | REST-API & MCP-Schnittstelle prüfen | **PASS (mit Architektur-Hinweis)** | `GET /api/health` → `200 OK`; `POST /api/mcp/call` `dashboard_summary` → `200 OK`; bei deaktiviertem Kill-Switch blockierte `case_create` mit HTTP `403`; nach Reaktivierung lief `case_create` (Stufe 1) mit HTTP `200`; `finance_execute_payment` (Stufe 3) wurde strikt mit HTTP `403` blockiert und im Audit-Log protokolliert. Hinweis: HTTP-JSON-Gateway, noch kein nativer MCP-`stdio`/SSE-Transport. |
| **13** | Vikunja-Integration prüfen | **PARTIAL (Mock-Adapter)** | Idempotenter Sync (`audit-vik-key-1` doppelt aufgerufen → exakt 1 Verknüpfung), Nicht-Abschluss-Regel (Task `VIK-2859` erledigt → Elternvorgang blieb offen) und Offline-Outbox (`vikunjaOnline: false` → `syncStatus: "pending_retry"` + `vikunja_sync`-Job) funktionieren in der Case Engine. **Es existieren jedoch keine echten HTTP-Requests an eine externe Vikunja-Instanz.** |

---

## 3. Abgrenzung nach Reifegrad

### A. Funktionierende Implementierungen (Echte Server-Logik)
- Deterministische Case Engine (`src/engine/caseEngine.ts`), 9 Workflows (`src/engine/workflows.ts`), Sicherheits-/Berechtigungsprüfung (`src/engine/security.ts`), Projekte & Ziele (`src/engine/projectsGoals.ts`).
- E-Mail-Dedup, Prompt-Injection-Firewall, JSON-/Halluzinations-Validierung und händlerspezifisches Matching (`src/engine/emailPipeline.ts`).
- Express-REST-API (`server.ts`) mit serverseitiger JSON-Persistenz (`data/hermes-state.json`) und Backup/Restore.
- Read-Only Secret-Status-Endpunkt (`GET /api/env-status`) und validierte Non-Secret-Einstellungen (`PATCH /api/settings`).
- 12 automatisierte Unit-Tests (`src/engine/caseEngine.test.ts`).

### B. Mock-Funktionen (Simulierte Adapter mit echter Geschäftslogik darum herum)
- **Vikunja-Adapter:** Simuliert externe Task-IDs (`VIK-xxxx`) und Offline-Verhalten, testet aber echte Idempotenz- und Outbox-Regeln lokal.
- **Ollama / Cloud-LLM:** Verwendet regelbasierte Extraktion und simuliert Offline-Warteschlangen; echte LLM-HTTP-Inferenz ist noch nicht verdrahtet.

### C. Platzhalter (UI-/Status-Repräsentation ohne Live-Backend-Client)
- **Paperless-ngx**, **ImmoDock**, **n8n**, **Telegram-Bot**: Werden in `Systemstatus` transparent als `Simuliert (Mock-Adapter)` bzw. `Geplant` ausgewiesen und besitzen Beispiel-Links in Seed-Daten, führen aber keine Live-Netzwerkaufrufe aus.

### D. Lediglich geplante Funktionen (Noch nicht implementiert)
- Relationale Datenbank (**PostgreSQL** inkl. ORM/SQL-Migrationen statt JSON-Datei).
- Benutzer-Authentifizierung / Session-Schutz für `/api/*` (aktuell Single-User-Heimnetz/Localhost-Annahme).
- Echter **IMAP-Poller / n8n-Webhook-Ingest** für reale E-Mails.
- Echter **Ollama/OpenAI/Gemini-HTTP-Client** (serverseitig mit den in `.env` gesetzten Tokens).
- Nativer **MCP-Server** über `stdio` oder SSE-Transport (zusätzlich zum bestehenden `/api/mcp/call`-HTTP-Endpunkt).
- Automatisierter Hintergrund-Worker für Outbox-Retries und zeitgesteuertes 19:00-Uhr-Briefing per Telegram.
