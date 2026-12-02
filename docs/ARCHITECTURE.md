# Hermes Cockpit — Architektur & Bestandsaufnahme (V0.1 – V0.8)

## 1. Bestandsaufnahme der Laufzeitumgebung

Die aktuelle Entwicklungsumgebung ist ein isolierter Node.js/TypeScript-Container ohne direkten Netzwerkzugriff auf den produktiven Tower-Docker-Host. Gemäß Abschnitt 3 der Spezifikation („Falls der Tower noch nicht direkt erreichbar ist, entwickle zunächst in einer isolierten lokalen Umgebung mit Mock-Integrationen und dokumentiere die notwendigen Verbindungsschritte“) gilt:

- **Aktiv & produktiv getestet**: Hermes Case Engine, versionierte Workflow Engine (Module A–I), Sicherheits- & Berechtigungsstufen (Stufe 1/2/3), Prompt-Injection-Firewall, E-Mail-Verarbeitungspipeline, MCP-Werkzeug-Gateway, Projekt- & Zielmanagement, Backup/Restore und das vollständige React-Cockpit.
- **Dokumentierte Mock-Integrationen** (eindeutig im Systemstatus gekennzeichnet): Vikunja, Ollama (Mac mini), n8n (HERMES-01 bis HERMES-16), Paperless-ngx, ImmoDock und Telegram. Bestehende produktive Systeme auf dem Tower wurden nicht verändert.

## 2. Schichtenarchitektur

1. **Hermes Cockpit UI (`src/components/`, `src/App.tsx`)**: Responsive Web-App (Hell-/Dunkelmodus, Europe/Berlin, EUR in Cent ohne Floating-Point-Fehler) für alle 17 Navigationsmodule.
2. **Hermes Case Engine (`src/engine/`)**: Reine, deterministische Geschäftslogik ohne UI- oder KI-Abhängigkeit:
   - `workflows.ts`: Versionierte Definitionen für Bestellungen, Retouren, Rechnungen, Familie & Schule, Haus & Energie, Immobilien, Verträge, IT & Technik sowie Allgemeine Vorgänge inkl. Rückschrittsschutz und Abschlusskriterien.
   - `security.ts`: 3-Stufen-Berechtigungsmodell, parametergebundene Freigabe-Hashes, zentraler KI-Schreib-Kill-Switch, Prompt-Injection-Scanner und `LOCAL_ONLY` / `HYBRID` / `CLOUD`-Provider-Routing.
   - `emailPipeline.ts`: Dublettenprüfung per Message-ID, händlerbezogenes Matching (identische Bestellnummern zweier Händler bleiben getrennt), Schema- & Quellenbeleg-Validierung.
   - `projectsGoals.ts`: 14-Schritt-Buchprojektvorlage mit Abnahmekriterien und periodenbezogene Zielstatistiken.
3. **API & MCP-Gateway (`server.ts`)**: Express-Server mit REST-API, MCP-Endpunkt (`/api/mcp/call`) über exakt dieselbe Case-Engine-Logik und persistenter Zustandsspeicherung (`data/hermes-state.json`, schema-kompatibel für spätere PostgreSQL-Migration).

## 3. Anbindung an den Tower (Nächste Schritte für Zielumgebung)

1. PostgreSQL-Verbindung über `.env` hinterlegen und `data/hermes-state.json`-Store auf PostgreSQL umstellen.
2. Vikunja-, Paperless-ngx- und ImmoDock-API-Tokens als geschützte Secrets konfigurieren (keine Klartext-Credentials im Repository).
3. Ollama-Endpunkt (`http://mac-mini.local:11434`) eintragen und `LOCAL_ONLY` beibehalten.
4. n8n-Workflows (`HERMES-01` bis `HERMES-16`) im Shadow Mode importieren und nach Verifizierung produktiv schalten.
