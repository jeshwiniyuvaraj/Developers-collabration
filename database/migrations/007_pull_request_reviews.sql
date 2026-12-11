CREATE TABLE codesync.github_user_links (
  user_id uuid PRIMARY KEY REFERENCES codesync.users(id) ON DELETE RESTRICT,
  github_user_id bigint NOT NULL UNIQUE CHECK (github_user_id > 0),
  credential bytea NOT NULL CHECK (octet_length(credential) BETWEEN 29 AND 8192),
  expires_at timestamptz NOT NULL,
  generation uuid NOT NULL
);

CREATE TABLE codesync.github_user_link_states (
  digest bytea PRIMARY KEY CHECK (octet_length(digest) = 32),
  session_key text NOT NULL REFERENCES codesync.sessions(sid) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES codesync.users(id) ON DELETE RESTRICT,
  verifier text NOT NULL CHECK (verifier ~ '^[A-Za-z0-9_-]{43}$'),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
CREATE INDEX github_user_link_states_expiry_idx ON codesync.github_user_link_states(expires_at);
CREATE UNIQUE INDEX github_user_link_states_user_idx ON codesync.github_user_link_states(user_id);

CREATE TABLE codesync.review_assignments (
  pull_request_id uuid NOT NULL REFERENCES codesync.pull_requests(id) ON DELETE RESTRICT,
  reviewer_id uuid NOT NULL REFERENCES codesync.users(id) ON DELETE RESTRICT,
  assigned_by uuid NOT NULL REFERENCES codesync.users(id) ON DELETE RESTRICT,
  assigned_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (pull_request_id, reviewer_id)
);
CREATE INDEX review_assignments_member_idx ON codesync.review_assignments(reviewer_id, pull_request_id);

CREATE TABLE codesync.review_events (
  id uuid PRIMARY KEY,
  pull_request_id uuid NOT NULL REFERENCES codesync.pull_requests(id) ON DELETE RESTRICT,
  github_review_id bigint NOT NULL UNIQUE CHECK (github_review_id > 0),
  reviewer_github_id bigint NOT NULL CHECK (reviewer_github_id > 0),
  actor_id uuid REFERENCES codesync.users(id) ON DELETE RESTRICT,
  state text NOT NULL CHECK (state IN ('APPROVED','CHANGES_REQUESTED','COMMENTED','DISMISSED')),
  original_state text CHECK (original_state IN ('APPROVED','CHANGES_REQUESTED','COMMENTED')),
  commit_sha text CHECK (commit_sha ~ '^[0-9a-f]{40}$'),
  body text CHECK (octet_length(body) <= 65536),
  submitted_at timestamptz NOT NULL,
  synced_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (pull_request_id, github_review_id)
);
CREATE INDEX review_events_history_idx ON codesync.review_events(pull_request_id, submitted_at DESC, github_review_id DESC);

CREATE TABLE codesync.review_coverage (
  pull_request_id uuid PRIMARY KEY REFERENCES codesync.pull_requests(id) ON DELETE RESTRICT,
  head_sha text NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  base_sha text NOT NULL CHECK (base_sha ~ '^[0-9a-f]{40}$'),
  complete boolean NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 5),
  next_attempt_at timestamptz
);

CREATE TABLE codesync.review_submissions (
  id uuid PRIMARY KEY,
  pull_request_id uuid NOT NULL REFERENCES codesync.pull_requests(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES codesync.users(id) ON DELETE RESTRICT,
  idempotency_key uuid NOT NULL,
  github_actor_id bigint NOT NULL CHECK (github_actor_id > 0),
  fingerprint bytea NOT NULL CHECK (octet_length(fingerprint) = 32),
  operation text NOT NULL CHECK (operation IN ('review','comment')),
  status text NOT NULL CHECK (status IN ('pending','confirmed','rejected','outcome_unknown')),
  expected_head_sha text CHECK (expected_head_sha ~ '^[0-9a-f]{40}$'),
  expected_base_sha text CHECK (expected_base_sha ~ '^[0-9a-f]{40}$'),
  dispatch_until timestamptz,
  provider_id bigint CHECK (provider_id > 0),
  provider_review_id bigint,
  provider_submitted_at timestamptz,
  result_state text CHECK (result_state IN ('APPROVED','CHANGES_REQUESTED','COMMENTED')),
  result_commit_sha text CHECK (result_commit_sha ~ '^[0-9a-f]{40}$'),
  revision_observation text CHECK (revision_observation IN ('current','moved','unverified')),
  failure_code text CHECK (failure_code IN ('GITHUB_REAUTHORIZATION_REQUIRED','GITHUB_ACTION_DENIED','GITHUB_ACTION_REJECTED','GITHUB_RATE_LIMITED')),
  retry_at timestamptz,
  evidence_id bigint CHECK (evidence_id > 0),
  evidence_at timestamptz,
  evidence_state text CHECK (evidence_state IN ('APPROVED','CHANGES_REQUESTED','COMMENTED')),
  reconciliation_attempts integer NOT NULL DEFAULT 0 CHECK (reconciliation_attempts BETWEEN 0 AND 5),
  reconcile_at timestamptz,
  reconciliation_fence uuid,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (actor_id, pull_request_id, idempotency_key),
  UNIQUE (pull_request_id, operation, provider_id),
  FOREIGN KEY (pull_request_id, provider_review_id) REFERENCES codesync.review_events(pull_request_id, github_review_id) ON DELETE RESTRICT,
  CHECK ((operation = 'review') = (expected_head_sha IS NOT NULL AND expected_base_sha IS NOT NULL)),
  CHECK ((expected_head_sha IS NULL) = (expected_base_sha IS NULL)),
  CHECK ((status = 'pending') = (dispatch_until IS NOT NULL)),
  CHECK ((status = 'rejected') = (failure_code IS NOT NULL)),
  CHECK ((evidence_id IS NULL) = (evidence_at IS NULL)),
  CHECK (evidence_id IS NULL OR (status='outcome_unknown' AND (operation='review')=(evidence_state IS NOT NULL))),
  CHECK (status <> 'confirmed' OR (provider_id IS NOT NULL AND provider_submitted_at IS NOT NULL AND
    (operation = 'comment' OR (provider_review_id IS NOT NULL AND provider_review_id = provider_id
      AND result_state IS NOT NULL AND result_commit_sha IS NOT NULL AND result_commit_sha = expected_head_sha)))),
  CHECK (updated_at >= created_at)
);
CREATE UNIQUE INDEX review_submissions_dispatch_idx ON codesync.review_submissions(actor_id, pull_request_id) WHERE status = 'pending';
CREATE INDEX review_submissions_expiry_idx ON codesync.review_submissions(dispatch_until) WHERE status = 'pending';
CREATE INDEX review_submissions_reconcile_idx ON codesync.review_submissions(reconcile_at,id)
  WHERE status='outcome_unknown' AND evidence_id IS NOT NULL;

GRANT SELECT, INSERT, DELETE ON codesync.github_user_links, codesync.github_user_link_states, codesync.review_assignments TO codesync_app;
GRANT UPDATE (github_user_id, credential, expires_at, generation) ON codesync.github_user_links TO codesync_app;
GRANT UPDATE (consumed_at) ON codesync.github_user_link_states TO codesync_app;
GRANT SELECT, INSERT ON codesync.review_events, codesync.review_coverage, codesync.review_submissions TO codesync_app;
GRANT UPDATE (state, original_state, body, actor_id, synced_at) ON codesync.review_events TO codesync_app;
GRANT UPDATE (head_sha, base_sha, complete, observed_at, attempt_count, next_attempt_at) ON codesync.review_coverage TO codesync_app;
GRANT UPDATE (status, dispatch_until, provider_id, provider_review_id, provider_submitted_at, result_state,
  result_commit_sha, revision_observation, failure_code, retry_at, updated_at, evidence_id,evidence_at,
  evidence_state,reconciliation_attempts,reconcile_at,reconciliation_fence) ON codesync.review_submissions TO codesync_app;
