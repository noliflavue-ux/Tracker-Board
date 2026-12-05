-- Hermes Cockpit V0.3 Migration:
-- Eigenständiger IMAP/SMTP-Connector, persistenter E-Mail-Eingang, PostgreSQL-Scheduler,
-- Automatisierungsprotokolle, autonome Hermes-Arbeitsaufträge und KI-Ausfallresilienz (ohne n8n).

-- 1. Extend jobs table for multi-day transient service outage handling (Ollama offline != permanent failure)
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS deferred_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS waiting_reason TEXT;
ALTER TABLE jobs DROP CONSTRAINT IF EXISTS jobs_status_check;
ALTER TABLE jobs DROP CONSTRAINT IF EXISTS jobs_status_chk;
ALTER TABLE jobs ADD CONSTRAINT jobs_status_chk
  CHECK (status IN ('queued', 'running', 'waiting_for_service', 'completed', 'failed', 'dead_letter'));

-- 2. Mail Accounts (IMAP & optional SMTP, encrypted credentials or server-side .env secret ref)
CREATE TABLE IF NOT EXISTS mail_accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  provider_preset TEXT NOT NULL DEFAULT 'standard_imap' CHECK (provider_preset IN ('icloud', 'standard_imap')),
  email_address TEXT NOT NULL,
  username TEXT NOT NULL,
  imap_host TEXT NOT NULL,
  imap_port INTEGER NOT NULL DEFAULT 993 CHECK (imap_port BETWEEN 1 AND 65535),
  imap_tls BOOLEAN NOT NULL DEFAULT TRUE,
  smtp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  smtp_host TEXT,
  smtp_port INTEGER DEFAULT 587 CHECK (smtp_port IS NULL OR (smtp_port BETWEEN 1 AND 65535)),
  smtp_tls BOOLEAN NOT NULL DEFAULT TRUE,
  smtp_from TEXT,
  secret_env_ref TEXT,
  encrypted_password TEXT,
  password_iv TEXT,
  password_auth_tag TEXT,
  credential_key_version INTEGER NOT NULL DEFAULT 1,
  credential_rotated_at TIMESTAMPTZ,
  folders_json JSONB NOT NULL DEFAULT '["INBOX"]'::jsonb,
  sync_interval_minutes INTEGER NOT NULL DEFAULT 5 CHECK (sync_interval_minutes BETWEEN 1 AND 1440),
  idle_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  initial_sync_since TIMESTAMPTZ,
  read_only_mode BOOLEAN NOT NULL DEFAULT TRUE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  sync_status TEXT NOT NULL DEFAULT 'idle' CHECK (sync_status IN ('idle', 'syncing', 'connected_idle', 'ok', 'error', 'disabled')),
  last_sync_at TIMESTAMPTZ,
  last_error TEXT,
  pending_messages_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS mail_accounts_email_host_uq ON mail_accounts(email_address, imap_host);

-- 3. Persistent IMAP Sync Cursor per Account & Folder (UID + UIDVALIDITY)
CREATE TABLE IF NOT EXISTS mail_folder_cursors (
  account_id TEXT NOT NULL REFERENCES mail_accounts(id) ON DELETE CASCADE,
  folder_path TEXT NOT NULL,
  uid_validity BIGINT NOT NULL DEFAULT 0,
  last_uid BIGINT NOT NULL DEFAULT 0,
  highest_modseq TEXT,
  uidvalidity_reset_count INTEGER NOT NULL DEFAULT 0,
  last_synced_at TIMESTAMPTZ,
  last_error TEXT,
  PRIMARY KEY (account_id, folder_path)
);

-- 4. Durable Pre-AI Raw Email Store (saved BEFORE any LLM processing, cross-account & cross-channel dedup)
CREATE TABLE IF NOT EXISTS raw_emails (
  id TEXT PRIMARY KEY,
  canonical_message_key TEXT NOT NULL,
  message_id TEXT NOT NULL,
  account_id TEXT REFERENCES mail_accounts(id) ON DELETE SET NULL,
  folder_path TEXT,
  uid BIGINT,
  uid_validity BIGINT,
  thread_id TEXT,
  in_reply_to TEXT,
  references_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  sender TEXT NOT NULL,
  recipients_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL DEFAULT '',
  body_html TEXT,
  quoted_excerpt TEXT,
  attachments_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  received_at TIMESTAMPTZ NOT NULL,
  source_origin TEXT NOT NULL DEFAULT 'imap_connector' CHECK (source_origin IN ('imap_connector', 'hermes_agent', 'rest_api')),
  processing_status TEXT NOT NULL DEFAULT 'stored' CHECK (processing_status IN ('stored', 'queued', 'processed', 'failed', 'duplicate')),
  linked_case_id TEXT REFERENCES cases(id) ON DELETE SET NULL,
  proposal_id TEXT,
  job_id TEXT,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS raw_emails_canonical_key_uq ON raw_emails(canonical_message_key);
CREATE UNIQUE INDEX IF NOT EXISTS raw_emails_account_folder_uid_uq
  ON raw_emails(account_id, folder_path, uid_validity, uid)
  WHERE account_id IS NOT NULL AND folder_path IS NOT NULL AND uid IS NOT NULL;

-- 5. Persistent SMTP Outbound Queue with Human Approval Gate & Ambiguous Send Protection
CREATE TABLE IF NOT EXISTS outbound_emails (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES mail_accounts(id) ON DELETE SET NULL,
  case_id TEXT REFERENCES cases(id) ON DELETE SET NULL,
  to_addresses_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  cc_addresses_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  in_reply_to TEXT,
  references_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  drafted_by TEXT NOT NULL DEFAULT 'Hermes',
  approval_id TEXT REFERENCES approvals(id) ON DELETE SET NULL,
  approval_status TEXT NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('not_requested', 'pending', 'approved', 'rejected')),
  auto_send_rule_id TEXT,
  parameter_hash TEXT NOT NULL,
  send_status TEXT NOT NULL DEFAULT 'awaiting_approval'
    CHECK (send_status IN ('draft', 'awaiting_approval', 'queued', 'sending', 'sent', 'failed', 'uncertain_manual_check', 'blocked')),
  smtp_message_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. PostgreSQL-Coordinated Scheduler (Zero Redis, Zero n8n, Europe/Berlin DST-aware)
CREATE TABLE IF NOT EXISTS scheduled_automations (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'monitoring',
  responsible_component TEXT NOT NULL DEFAULT 'hermes-worker',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  schedule_kind TEXT NOT NULL DEFAULT 'interval' CHECK (schedule_kind IN ('interval', 'daily_berlin', 'weekly_berlin', 'oneshot')),
  interval_minutes INTEGER,
  time_of_day_berlin TEXT,
  day_of_week_berlin INTEGER CHECK (day_of_week_berlin IS NULL OR (day_of_week_berlin BETWEEN 0 AND 6)),
  timezone TEXT NOT NULL DEFAULT 'Europe/Berlin',
  catch_up_missed BOOLEAN NOT NULL DEFAULT TRUE,
  next_run_at TIMESTAMPTZ NOT NULL,
  last_run_at TIMESTAMPTZ,
  last_outcome TEXT NOT NULL DEFAULT 'never' CHECK (last_outcome IN ('never', 'success', 'partial', 'error', 'skipped')),
  last_processed_count INTEGER NOT NULL DEFAULT 0,
  last_summary TEXT,
  last_error TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  lease_owner TEXT,
  lease_expires_at TIMESTAMPTZ,
  config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS scheduled_automations_key_uq ON scheduled_automations(key);

-- 7. Automation Run History
CREATE TABLE IF NOT EXISTS automation_runs (
  id TEXT PRIMARY KEY,
  automation_key TEXT NOT NULL REFERENCES scheduled_automations(key) ON DELETE CASCADE,
  trigger_source TEXT NOT NULL DEFAULT 'scheduler' CHECK (trigger_source IN ('scheduler', 'manual', 'catchup')),
  triggered_by TEXT NOT NULL DEFAULT 'hermes-worker',
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'success', 'partial', 'error')),
  processed_count INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  error_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

-- 8. Autonomous Hermes Agent Work Orders (Pull/Claim with Lease Locking)
CREATE TABLE IF NOT EXISTS agent_work_orders (
  id TEXT PRIMARY KEY,
  case_id TEXT REFERENCES cases(id) ON DELETE SET NULL,
  case_number TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  source_refs_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  allowed_tools_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  permission_scope TEXT NOT NULL DEFAULT 'tier1_only' CHECK (permission_scope IN ('readonly', 'tier1_only', 'tier2_with_approval')),
  priority TEXT NOT NULL DEFAULT 'Normal' CHECK (priority IN ('Niedrig', 'Normal', 'Hoch', 'Kritisch')),
  due_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'claimed', 'in_progress', 'awaiting_approval', 'completed', 'failed', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  lease_owner TEXT,
  lease_expires_at TIMESTAMPTZ,
  result_json JSONB,
  evidence_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  approval_status TEXT NOT NULL DEFAULT 'not_required'
    CHECK (approval_status IN ('not_required', 'pending', 'approved', 'rejected')),
  approval_id TEXT REFERENCES approvals(id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT 'System',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS agent_work_orders_idem_uq ON agent_work_orders(idempotency_key);
