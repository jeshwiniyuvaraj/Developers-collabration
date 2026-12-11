CREATE TABLE codesync.workspaces (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 80 AND name = btrim(name)),
  name_key text COLLATE "C" NOT NULL,
  slug text COLLATE "C" NOT NULL CONSTRAINT workspace_slug_unique UNIQUE CHECK (
    length(slug) BETWEEN 3 AND 63 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
  ),
  created_by uuid NOT NULL REFERENCES codesync.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE codesync.workspace_members (
  workspace_id uuid NOT NULL REFERENCES codesync.workspaces(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES codesync.users(id) ON DELETE RESTRICT,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX workspace_members_user_idx ON codesync.workspace_members (user_id, workspace_id);
CREATE INDEX workspace_members_role_idx ON codesync.workspace_members (workspace_id, role, user_id);

CREATE TABLE codesync.teams (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES codesync.workspaces(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 80 AND name = btrim(name)),
  name_key text COLLATE "C" NOT NULL,
  description text CHECK (length(description) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  CONSTRAINT team_name_unique UNIQUE (workspace_id, name_key)
);

CREATE TABLE codesync.team_members (
  workspace_id uuid NOT NULL,
  team_id uuid NOT NULL,
  user_id uuid NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, user_id),
  FOREIGN KEY (workspace_id, team_id) REFERENCES codesync.teams(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, user_id) REFERENCES codesync.workspace_members(workspace_id, user_id) ON DELETE RESTRICT
);
CREATE INDEX team_members_user_idx ON codesync.team_members (workspace_id, user_id, team_id);

CREATE TABLE codesync.invitations (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES codesync.workspaces(id) ON DELETE RESTRICT,
  email text COLLATE "C" NOT NULL CHECK (
    length(email) BETWEEN 3 AND 254 AND email = lower(email) AND email = btrim(email)
  ),
  invited_by uuid NOT NULL REFERENCES codesync.users(id) ON DELETE RESTRICT,
  role text NOT NULL CHECK (role IN ('admin', 'member')),
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'declined', 'expired', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  issued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  resolved_at timestamptz,
  CHECK (expires_at > issued_at AND issued_at >= created_at),
  CHECK ((status = 'pending') = (resolved_at IS NULL)),
  CHECK (resolved_at >= issued_at)
);
CREATE UNIQUE INDEX invitations_pending_recipient_idx
  ON codesync.invitations (workspace_id, email) WHERE status = 'pending';
CREATE INDEX invitations_pending_order_idx
  ON codesync.invitations (workspace_id, issued_at DESC, id DESC) WHERE status = 'pending';
CREATE INDEX invitations_pending_expiry_idx
  ON codesync.invitations (expires_at, id) WHERE status = 'pending';
CREATE INDEX invitations_pending_issuer_idx
  ON codesync.invitations (workspace_id, invited_by) WHERE status = 'pending';
CREATE INDEX invitations_terminal_retention_idx ON codesync.invitations (resolved_at, id)
  WHERE resolved_at IS NOT NULL;

CREATE TABLE codesync.workspace_activity (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES codesync.workspaces(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES codesync.users(id) ON DELETE RESTRICT,
  target_id uuid,
  type text NOT NULL CHECK (type IN (
    'workspace_created', 'workspace_updated', 'member_left', 'member_removed',
    'member_role_changed', 'ownership_transferred', 'invitation_issued',
    'invitation_reissued', 'invitation_accepted', 'invitation_declined', 'invitation_revoked',
    'team_created', 'team_updated', 'team_deleted', 'team_member_added', 'team_member_removed'
  )),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX workspace_activity_page_idx
  ON codesync.workspace_activity (workspace_id, occurred_at DESC, id DESC);
CREATE INDEX workspace_activity_retention_idx ON codesync.workspace_activity (occurred_at, id);

GRANT SELECT, INSERT ON codesync.workspaces TO codesync_app;
GRANT UPDATE (name, name_key, slug, updated_at) ON codesync.workspaces TO codesync_app;
GRANT SELECT, INSERT, DELETE ON codesync.workspace_members TO codesync_app;
GRANT UPDATE (role, updated_at) ON codesync.workspace_members TO codesync_app;
GRANT SELECT, INSERT, DELETE ON codesync.teams TO codesync_app;
GRANT UPDATE (name, name_key, description, updated_at) ON codesync.teams TO codesync_app;
GRANT SELECT, INSERT, DELETE ON codesync.team_members TO codesync_app;
GRANT SELECT, INSERT, DELETE ON codesync.invitations TO codesync_app;
GRANT UPDATE (invited_by, token_hash, status, updated_at, issued_at, expires_at, resolved_at)
  ON codesync.invitations TO codesync_app;
GRANT SELECT, INSERT, DELETE ON codesync.workspace_activity TO codesync_app;
