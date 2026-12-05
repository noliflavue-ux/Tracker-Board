# Hermes Cockpit – Agenten- & Entwicklerleitfaden (V0.3 Standalone ohne n8n)

## Verbindliche Architekturregeln

1. **Vollständig eigenständig ohne n8n**:
   - Hermes Cockpit darf weder für Installation noch Betrieb, E-Mail-Verarbeitung, Zeitsteuerung, Hintergrundverarbeitung oder Systemintegrationen auf n8n, Node-RED, Make oder Zapier angewiesen sein.
   - Legacy-n8n-Beispiele liegen ausschließlich archiviert unter `integrations/legacy-n8n-examples/` und werden nicht aktiv benötigt.
2. **Kein Cloud-Lock-in & kein Redis**:
   - Kein Google Cloud SQL, kein Firebase/Firestore, keine verpflichtende Google-Auth, keine verpflichtende Cloud-KI, kein Redis.
   - Produktiv-Stack auf dem Linux-Tower besteht aus exakt **3 Containern**: `hermes-postgres`, `hermes-cockpit` und `hermes-worker`.
3. **Aufgabentrennung**:
   - **Hermes Cockpit**: Deterministische Automatisierung, Case Engine, Workflow Engine, IMAP/SMTP-Connector, PostgreSQL-Scheduler (`Europe/Berlin`), Job-Queue, REST-API, MCP-Server, Benutzeroberfläche.
   - **Hermes Agent**: Intelligente Sachbearbeitung, komplexe Entscheidungen, Recherche, Korrespondenz via 27 MCP-Werkzeuge + autonome Arbeitsaufträge (`agent_work_orders`) mit atomarem Pull/Claim-Lease.
   - **Lokale KI (Ollama auf Mac mini)**: Klassifikation, strukturierte JSON-Extraktion, Textverständnis (`LOCAL_ONLY` als Standard, kein automatischer Cloud-Fallback).
   - **Vikunja**: Führend für menschliche Aufgaben.
   - **Paperless-ngx**: Führend für Dokumente (lesende Suche/Metadaten/Verknüpfung).
   - **ImmoDock**: Führend für Immobilienverwaltung (Verknüpfung ohne Stammdaten-Duplizierung).
4. **Sicherheits- & Datenregeln**:
   - E-Mails werden **vor** jeder KI-Verarbeitung dauerhaft und idempotent in `raw_emails` gespeichert (kanonischer Schlüssel verhindert Duplikate über IMAP-Connector, REST-API und Hermes Agent hinweg).
   - IMAP-Zugriff ist standardmäßig **read-only** (kein Löschen, kein Verschieben, kein `\Seen`-Mutieren).
   - E-Mail-Zugangsdaten werden mit AES-256-GCM und separatem serverseitigem Master-Key (`HERMES_CREDENTIALS_KEY`) verschlüsselt oder per `.env`-Referenz aufgelöst und **niemals** an das Frontend zurückgegeben.
   - Ausgehende E-Mails (`outbound_emails`) erfordern strikt eine menschliche Stufe-2-Freigabe; bei unklarem SMTP-Netzwerkfehler erfolgt **kein** automatischer Doppelversand (`uncertain_manual_check`).
   - Transiente KI-Ausfälle (auch mehrtägige Ollama-Ausfälle) verschieben Jobs in `waiting_for_service`, ohne `max_attempts` Richtung `dead_letter` zu verbrauchen.
   - Im Produktivbetrieb (`NODE_ENV=production`) verweigert das System den Start ohne echte PostgreSQL-`DATABASE_URL`; Demo-Reset und Test-Endpunkte sind gesperrt.

## Wichtige Befehle

- `npm run dev` — Lokaler Entwicklungsserver (Port 3000)
- `npm run worker` — Eigenständiger Hintergrund-Worker (IMAP IDLE + Scheduler + Job-Queue + Monitoring)
- `npm run mcp:stdio` — Standard-MCP-Server über `stdio`
- `npm run db:migrate` — Versionierte PostgreSQL-Migrationen ausführen (`drizzle/0000_initial.sql`, `drizzle/0001_v03_standalone_mail_scheduler_workorders.sql`)
- `npm run lint` — TypeScript-Prüfung (`tsc --noEmit`)
- `npm run build` — Frontend-Produktionsbuild (`dist/`)
- `npm run test:all` — Vollständige Testsuite (Case Engine + V0.2 Integration + 22 V0.3 Standalone-Szenarien)
