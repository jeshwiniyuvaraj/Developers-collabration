CREATE TABLE codesync.github_installations (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES codesync.workspaces(id) ON DELETE RESTRICT,
  github_installation_id bigint NOT NULL UNIQUE CHECK (github_installation_id > 0),
  github_app_id bigint NOT NULL CHECK (github_app_id > 0),
  account_github_id bigint NOT NULL CHECK (account_github_id > 0),
  account_login text NOT NULL CHECK (length(account_login) BETWEEN 1 AND 100),
  access_status text NOT NULL DEFAULT 'allowed' CHECK (access_status IN ('allowed', 'hold', 'revoked')),
  access_epoch bigint NOT NULL DEFAULT 0 CHECK (access_epoch >= 0),
  last_verified_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (workspace_id, id)
);
CREATE INDEX github_installations_workspace_idx ON codesync.github_installations (workspace_id, created_at DESC, id DESC);

CREATE TABLE codesync.repositories (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  installation_id uuid NOT NULL,
  github_repo_id bigint NOT NULL UNIQUE CHECK (github_repo_id > 0),
  full_name text NOT NULL CHECK (length(full_name) BETWEEN 3 AND 220),
  visibility text NOT NULL CHECK (visibility IN ('public', 'private', 'internal')),
  default_branch text CHECK (octet_length(default_branch) <= 255),
  access_status text NOT NULL DEFAULT 'allowed' CHECK (access_status IN ('allowed', 'hold', 'revoked')),
  projection_revision bigint NOT NULL DEFAULT 0 CHECK (projection_revision >= 0),
  sync_status text NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending', 'syncing', 'synced', 'failed')),
  sync_checkpoint jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(sync_checkpoint) = 'object'),
  sync_failures integer NOT NULL DEFAULT 0 CHECK (sync_failures >= 0),
  sync_next_attempt_at timestamptz DEFAULT statement_timestamp(),
  sync_lease_token uuid,
  sync_lease_expires_at timestamptz,
  last_attempted_at timestamptz,
  synced_at timestamptz,
  last_provider_observed_at timestamptz,
  last_verified_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  last_sync_error_code text,
  coverage_gap boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (workspace_id, project_id) REFERENCES codesync.projects(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, installation_id) REFERENCES codesync.github_installations(workspace_id, id) ON DELETE RESTRICT,
  CHECK ((sync_lease_token IS NULL) = (sync_lease_expires_at IS NULL)),
  CHECK ((sync_status = 'syncing') = (sync_lease_token IS NOT NULL))
);
CREATE INDEX repositories_project_idx ON codesync.repositories (workspace_id, project_id, created_at DESC, id DESC);
CREATE INDEX repositories_installation_idx ON codesync.repositories (workspace_id, installation_id, id);
CREATE INDEX repositories_due_idx ON codesync.repositories (sync_next_attempt_at, id) WHERE sync_status = 'pending';
CREATE INDEX repositories_lease_idx ON codesync.repositories (sync_lease_expires_at, id) WHERE sync_status = 'syncing';

CREATE TABLE codesync.commits (
  repository_id uuid NOT NULL REFERENCES codesync.repositories(id) ON DELETE RESTRICT,
  sha text NOT NULL CHECK (sha ~ '^[0-9a-f]{40}$'),
  message text NOT NULL CHECK (length(message) <= 16384),
  author_github_id bigint CHECK (author_github_id > 0),
  provider_authored_at timestamptz,
  committed_at timestamptz NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  last_synced_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (repository_id, sha)
);
CREATE INDEX commits_history_idx ON codesync.commits (repository_id, committed_at DESC, sha DESC);

CREATE TABLE codesync.pull_requests (
  id uuid PRIMARY KEY,
  repository_id uuid NOT NULL REFERENCES codesync.repositories(id) ON DELETE RESTRICT,
  github_pr_id bigint NOT NULL CHECK (github_pr_id > 0),
  number bigint NOT NULL CHECK (number > 0),
  title text NOT NULL CHECK (length(title) <= 1024),
  state text NOT NULL CHECK (state IN ('open', 'closed', 'merged')),
  head_ref text NOT NULL CHECK (octet_length(head_ref) BETWEEN 1 AND 255),
  base_ref text NOT NULL CHECK (octet_length(base_ref) BETWEEN 1 AND 255),
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  base_sha text NOT NULL CHECK (base_sha ~ '^[0-9a-f]{40}$'),
  author_github_id bigint CHECK (author_github_id > 0),
  provider_created_at timestamptz NOT NULL,
  provider_updated_at timestamptz NOT NULL,
  provider_closed_at timestamptz,
  merged_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  last_synced_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (repository_id, number),
  UNIQUE (repository_id, github_pr_id),
  CHECK ((state = 'merged') = (merged_at IS NOT NULL))
);
CREATE INDEX pull_requests_created_idx ON codesync.pull_requests (repository_id, provider_created_at DESC, number DESC);
CREATE INDEX pull_requests_state_idx ON codesync.pull_requests (repository_id, state, provider_created_at DESC, number DESC);

CREATE TABLE codesync.webhook_deliveries (
  delivery_id uuid PRIMARY KEY,
  event text NOT NULL CHECK (event ~ '^[a-z_]{1,64}$'),
  action text CHECK (action ~ '^[a-z_]{1,64}$'),
  github_installation_id bigint CHECK (github_installation_id > 0),
  github_repo_id bigint CHECK (github_repo_id > 0),
  workspace_id uuid,
  installation_id uuid,
  payload jsonb CHECK (jsonb_typeof(payload) = 'object'),
  payload_digest bytea NOT NULL CHECK (octet_length(payload_digest) = 32),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'retry_scheduled', 'processed', 'ignored', 'failed')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  failure_count integer NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  next_attempt_at timestamptz DEFAULT statement_timestamp(),
  lease_token uuid,
  lease_expires_at timestamptz,
  access_gate_pending boolean NOT NULL DEFAULT false,
  work_checkpoint jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(work_checkpoint) = 'object'),
  last_error_code text,
  completed_at timestamptz,
  received_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (workspace_id, installation_id) REFERENCES codesync.github_installations(workspace_id, id) MATCH FULL ON DELETE RESTRICT,
  CHECK ((lease_token IS NULL) = (lease_expires_at IS NULL)),
  CHECK ((status = 'processing') = (lease_token IS NOT NULL)),
  CHECK ((status IN ('processed', 'ignored', 'failed')) = (completed_at IS NOT NULL)),
  CHECK (status NOT IN ('pending', 'retry_scheduled') OR next_attempt_at IS NOT NULL),
  CHECK (NOT access_gate_pending OR github_installation_id IS NOT NULL)
);
CREATE INDEX webhook_deliveries_due_idx ON codesync.webhook_deliveries (next_attempt_at, delivery_id) WHERE status IN ('pending', 'retry_scheduled');
CREATE INDEX webhook_deliveries_lease_idx ON codesync.webhook_deliveries (lease_expires_at, delivery_id) WHERE status = 'processing';
CREATE INDEX webhook_deliveries_access_gate_idx ON codesync.webhook_deliveries (github_installation_id, github_repo_id) WHERE access_gate_pending;
CREATE INDEX webhook_deliveries_retention_idx ON codesync.webhook_deliveries (completed_at, delivery_id) WHERE payload IS NOT NULL;

CREATE TABLE codesync.github_connection_states (
  state_digest bytea PRIMARY KEY CHECK (octet_length(state_digest) = 32),
  session_key text NOT NULL REFERENCES codesync.sessions(sid) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES codesync.users(id) ON DELETE RESTRICT,
  workspace_id uuid NOT NULL REFERENCES codesync.workspaces(id) ON DELETE RESTRICT,
  project_id uuid,
  github_app_id bigint NOT NULL CHECK (github_app_id > 0),
  stage text NOT NULL CHECK (stage IN ('install', 'authorize')),
  candidate_id bigint CHECK (candidate_id > 0),
  verifier text CHECK (verifier ~ '^[A-Za-z0-9_-]{43}$'),
  issued_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (workspace_id, project_id) REFERENCES codesync.projects(workspace_id, id) ON DELETE RESTRICT,
  CHECK ((stage = 'authorize') = (verifier IS NOT NULL)),
  CHECK (expires_at > issued_at)
);
CREATE INDEX github_connection_session_idx ON codesync.github_connection_states (session_key, issued_at);
CREATE INDEX github_connection_expiry_idx ON codesync.github_connection_states (expires_at);

GRANT SELECT, INSERT ON codesync.github_installations, codesync.repositories, codesync.commits, codesync.pull_requests, codesync.webhook_deliveries TO codesync_app;
GRANT SELECT, INSERT, DELETE ON codesync.github_connection_states TO codesync_app;
GRANT UPDATE (account_login, access_status, access_epoch, last_verified_at, updated_at) ON codesync.github_installations TO codesync_app;
GRANT UPDATE (full_name, visibility, default_branch, access_status, projection_revision, sync_status, sync_checkpoint, sync_failures,
  sync_next_attempt_at, sync_lease_token, sync_lease_expires_at, last_attempted_at, synced_at, last_provider_observed_at,
  last_verified_at, last_sync_error_code, coverage_gap, updated_at) ON codesync.repositories TO codesync_app;
GRANT UPDATE (author_github_id, updated_at, last_synced_at) ON codesync.commits TO codesync_app;
GRANT UPDATE (title, state, head_ref, base_ref, head_sha, base_sha, author_github_id, provider_updated_at,
  provider_closed_at, merged_at, updated_at, last_synced_at) ON codesync.pull_requests TO codesync_app;
GRANT UPDATE (payload, status, attempt_count, failure_count, next_attempt_at, lease_token, lease_expires_at, work_checkpoint,
  access_gate_pending, last_error_code, completed_at, updated_at) ON codesync.webhook_deliveries TO codesync_app;
