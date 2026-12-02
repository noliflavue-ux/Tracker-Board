-- Hermes Cockpit V0.2 — Initial PostgreSQL Migration (0000_initial.sql)
-- Standard PostgreSQL 16+ DDL (compatible with Docker PostgreSQL & PGlite dev adapter)

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS system_state_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  schema_version TEXT NOT NULL,
  data_mode TEXT NOT NULL DEFAULT 'production' CHECK (data_mode IN ('production', 'demo')),
  next_case_sequence INTEGER NOT NULL DEFAULT 1 CHECK (next_case_sequence >= 1),
  last_backup_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settings_json JSONB NOT NULL,
  integrations_json JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cases (
  id TEXT PRIMARY KEY,
  case_number TEXT NOT NULL UNIQUE,
  case_type_id TEXT NOT NULL,
  workflow_version TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  processing_status TEXT NOT NULL,
  workflow_state TEXT NOT NULL,
  responsibility TEXT NOT NULL,
  urgency TEXT NOT NULL,
  is_overdue BOOLEAN NOT NULL DEFAULT FALSE,
  next_step TEXT NOT NULL DEFAULT '',
  waiting_since TIMESTAMPTZ,
  waiting_on_party TEXT,
  next_follow_up_at TIMESTAMPTZ,
  suggested_delay_action TEXT,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  document_links_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  related_case_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  project_id TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  is_test_data BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cases_type_status ON cases (case_type_id, processing_status);
CREATE INDEX IF NOT EXISTS idx_cases_overdue ON cases (is_overdue) WHERE is_overdue = TRUE;

CREATE TABLE IF NOT EXISTS case_deadlines (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  due_at TIMESTAMPTZ NOT NULL,
  kind TEXT NOT NULL,
  completed BOOLEAN NOT NULL DEFAULT FALSE,
  confirmed_by_human BOOLEAN NOT NULL DEFAULT FALSE,
  source_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_case_deadlines_case_id ON case_deadlines (case_id);
CREATE INDEX IF NOT EXISTS idx_case_deadlines_open_due ON case_deadlines (due_at) WHERE completed = FALSE;

CREATE TABLE IF NOT EXISTS case_events (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  timestamp TIMESTAMPTZ NOT NULL,
  event_occurred_at TIMESTAMPTZ NOT NULL,
  actor TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  source_id TEXT,
  idempotency_key TEXT UNIQUE,
  previous_value TEXT,
  new_value TEXT
);

CREATE INDEX IF NOT EXISTS idx_case_events_case_ts ON case_events (case_id, timestamp DESC);

CREATE TABLE IF NOT EXISTS case_sources (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  source_type TEXT NOT NULL,
  message_id TEXT,
  received_at TIMESTAMPTZ NOT NULL,
  excerpt TEXT NOT NULL DEFAULT '',
  extracted_field TEXT NOT NULL,
  extracted_value TEXT NOT NULL,
  extraction_method TEXT NOT NULL,
  model_name TEXT,
  prompt_version TEXT,
  validated BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_case_sources_case_id ON case_sources (case_id);

CREATE TABLE IF NOT EXISTS vikunja_task_links (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  external_task_id TEXT NOT NULL,
  external_project_id INTEGER,
  project_title TEXT NOT NULL,
  title TEXT NOT NULL,
  action_required TEXT NOT NULL DEFAULT '',
  due_at TIMESTAMPTZ,
  priority INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 5),
  completed BOOLEAN NOT NULL DEFAULT FALSE,
  manually_edited_in_vikunja BOOLEAN NOT NULL DEFAULT FALSE,
  sync_status TEXT NOT NULL DEFAULT 'synced',
  last_synced_at TIMESTAMPTZ NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE
);

CREATE INDEX IF NOT EXISTS idx_vikunja_links_case_id ON vikunja_task_links (case_id);
CREATE INDEX IF NOT EXISTS idx_vikunja_links_ext_id ON vikunja_task_links (external_task_id);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  case_id TEXT REFERENCES cases(id) ON DELETE SET NULL,
  case_number TEXT,
  action_type TEXT NOT NULL,
  tier INTEGER NOT NULL CHECK (tier IN (1, 2, 3)),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  parameters_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  parameter_hash TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  assigned_to TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ,
  decided_by TEXT,
  decision_note TEXT
);

CREATE TABLE IF NOT EXISTS ai_inbox_proposals (
  id TEXT PRIMARY KEY,
  received_at TIMESTAMPTZ NOT NULL,
  message_id TEXT NOT NULL UNIQUE,
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  classification TEXT NOT NULL,
  routing_stage TEXT NOT NULL,
  model_used TEXT NOT NULL,
  proposed_action TEXT NOT NULL,
  target_case_id TEXT REFERENCES cases(id) ON DELETE SET NULL,
  target_case_number TEXT,
  case_type_id TEXT NOT NULL,
  extracted_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  evidence_excerpt TEXT NOT NULL DEFAULT '',
  validation_status TEXT NOT NULL,
  validation_message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'rejected', 'quarantined')),
  is_shadow_mode BOOLEAN NOT NULL DEFAULT TRUE,
  decided_at TIMESTAMPTZ,
  decided_by TEXT
);

CREATE TABLE IF NOT EXISTS processed_messages (
  message_id TEXT PRIMARY KEY,
  thread_id TEXT,
  in_reply_to TEXT,
  sender TEXT,
  subject TEXT,
  source_channel TEXT NOT NULL DEFAULT 'api',
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  template_type TEXT NOT NULL,
  status TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  production_version TEXT NOT NULL DEFAULT 'v0.1.0',
  verified_version TEXT,
  github_repo TEXT,
  local_path TEXT,
  blocker_note TEXT,
  risk_note TEXT,
  next_step TEXT NOT NULL DEFAULT '',
  milestones_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  linked_case_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  linked_goal_id TEXT,
  is_test_data BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  cadence TEXT NOT NULL,
  calculation_mode TEXT NOT NULL,
  success_criterion TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT '',
  target_per_period INTEGER NOT NULL DEFAULT 1,
  total_target INTEGER NOT NULL DEFAULT 1,
  periods_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  linked_project_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  hermes_suggestion TEXT,
  is_test_data BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed', 'dead_letter')),
  idempotency_key TEXT NOT NULL UNIQUE,
  payload_summary TEXT NOT NULL,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  source_ref TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  next_run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lease_owner TEXT,
  lease_expires_at TIMESTAMPTZ,
  result_proof_json JSONB,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_jobs_claim ON jobs (status, next_run_at);

CREATE TABLE IF NOT EXISTS outbox_events (
  id TEXT PRIMARY KEY,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dispatched', 'failed', 'dead_letter')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  dispatched_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_outbox_pending ON outbox_events (status, next_run_at);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  delivery_key TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ,
  UNIQUE (provider, delivery_key)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor TEXT NOT NULL,
  actor_role TEXT NOT NULL DEFAULT 'system',
  actor_subject TEXT NOT NULL DEFAULT 'system',
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  tier INTEGER NOT NULL DEFAULT 1,
  outcome TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_log_ts ON audit_log (timestamp DESC);

CREATE TABLE IF NOT EXISTS auth_users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'user', 'hermes_agent', 'n8n_service', 'readonly_integration')),
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS service_tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'user', 'hermes_agent', 'n8n_service', 'readonly_integration')),
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ
);
