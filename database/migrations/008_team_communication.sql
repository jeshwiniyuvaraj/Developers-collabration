CREATE TABLE codesync.channels (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES codesync.workspaces(id) ON DELETE RESTRICT,
  project_id uuid,
  type text NOT NULL CHECK (type IN ('workspace','project','dm')),
  name text,
  name_key text COLLATE "C",
  dm_user_low_id uuid REFERENCES codesync.users(id) ON DELETE RESTRICT,
  dm_user_high_id uuid REFERENCES codesync.users(id) ON DELETE RESTRICT,
  created_by uuid NOT NULL REFERENCES codesync.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  archived_by uuid REFERENCES codesync.users(id) ON DELETE RESTRICT,
  last_change_seq bigint NOT NULL DEFAULT 0 CHECK (last_change_seq >= 0),
  UNIQUE (workspace_id,id),
  FOREIGN KEY (workspace_id,project_id) REFERENCES codesync.projects(workspace_id,id) ON DELETE RESTRICT,
  CHECK ((type='project') = (project_id IS NOT NULL)),
  CHECK ((archived_at IS NULL) = (archived_by IS NULL)),
  CHECK (archived_at >= created_at),
  CHECK (
    (type='dm' AND dm_user_low_id IS NOT NULL AND dm_user_high_id IS NOT NULL
      AND dm_user_low_id < dm_user_high_id AND created_by IN (dm_user_low_id,dm_user_high_id)
      AND name IS NULL AND name_key IS NULL AND archived_at IS NULL)
    OR (type<>'dm' AND name IS NOT NULL AND name_key IS NOT NULL AND name=btrim(name)
      AND char_length(name) BETWEEN 2 AND 80 AND name !~ '[[:cntrl:]]'
      AND dm_user_low_id IS NULL AND dm_user_high_id IS NULL)
  )
);
CREATE UNIQUE INDEX channels_workspace_name_idx ON codesync.channels(workspace_id,name_key) WHERE type='workspace';
CREATE UNIQUE INDEX channels_project_name_idx ON codesync.channels(workspace_id,project_id,name_key) WHERE type='project';
CREATE UNIQUE INDEX channels_dm_pair_idx ON codesync.channels(workspace_id,dm_user_low_id,dm_user_high_id) WHERE type='dm';
CREATE INDEX channels_catalog_idx ON codesync.channels(workspace_id,created_at DESC,id DESC);

CREATE TABLE codesync.channel_members (
  workspace_id uuid NOT NULL,
  channel_id uuid NOT NULL,
  user_id uuid NOT NULL,
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel_id,user_id),
  FOREIGN KEY (workspace_id,channel_id) REFERENCES codesync.channels(workspace_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id,user_id) REFERENCES codesync.workspace_members(workspace_id,user_id) ON DELETE RESTRICT
);
CREATE INDEX channel_members_workspace_user_idx ON codesync.channel_members(workspace_id,user_id,channel_id);

CREATE TABLE codesync.messages (
  id uuid PRIMARY KEY,
  channel_id uuid NOT NULL REFERENCES codesync.channels(id) ON DELETE RESTRICT,
  author_id uuid NOT NULL REFERENCES codesync.users(id) ON DELETE RESTRICT,
  client_message_id uuid NOT NULL,
  body text,
  snippet_language text CHECK (snippet_language IN ('text','javascript','typescript','json','sql','bash','html','css')),
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz,
  deleted_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_seq bigint NOT NULL CHECK (created_seq > 0),
  change_seq bigint NOT NULL CHECK (change_seq >= created_seq),
  UNIQUE (channel_id,author_id,client_message_id),
  UNIQUE (channel_id,created_seq),
  UNIQUE (channel_id,change_seq),
  CHECK (edited_at >= created_at),
  CHECK (deleted_at >= created_at AND deleted_at >= coalesce(edited_at,created_at)),
  CHECK ((deleted_at IS NOT NULL AND body IS NULL AND snippet_language IS NULL)
    OR (deleted_at IS NULL AND body IS NOT NULL AND char_length(body) BETWEEN 1 AND 4000 AND octet_length(body) <= 8192))
);

GRANT SELECT,INSERT ON codesync.channels,codesync.messages TO codesync_app;
GRANT SELECT,INSERT,DELETE ON codesync.channel_members TO codesync_app;
GRANT UPDATE (archived_at,archived_by,last_change_seq) ON codesync.channels TO codesync_app;
GRANT UPDATE (body,snippet_language,edited_at,deleted_at,version,change_seq) ON codesync.messages TO codesync_app;
