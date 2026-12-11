CREATE TABLE codesync.projects (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES codesync.workspaces(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 100 AND name = btrim(name)),
  name_key text NOT NULL,
  description text CHECK (char_length(description) BETWEEN 1 AND 2000),
  deadline date CHECK (deadline BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'in_progress', 'on_hold', 'completed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CONSTRAINT projects_workspace_id_key UNIQUE (workspace_id, id),
  CHECK (updated_at >= created_at),
  CHECK (archived_at >= created_at)
);
CREATE INDEX projects_workspace_page_idx ON codesync.projects (workspace_id, created_at DESC, id DESC);

CREATE TABLE codesync.project_members (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('lead', 'member')),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, user_id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES codesync.projects (workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, user_id) REFERENCES codesync.workspace_members (workspace_id, user_id) ON DELETE RESTRICT,
  CHECK (updated_at >= assigned_at)
);
CREATE INDEX project_members_workspace_user_idx ON codesync.project_members (workspace_id, user_id, project_id);

CREATE TABLE codesync.milestones (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES codesync.projects(id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 100 AND title = btrim(title)),
  due_date date NOT NULL CHECK (due_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'in_progress', 'completed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (updated_at >= created_at)
);
CREATE INDEX milestones_project_page_idx ON codesync.milestones (project_id, due_date, id);

GRANT SELECT, INSERT ON codesync.projects TO codesync_app;
GRANT UPDATE (name, name_key, description, deadline, status, updated_at, archived_at) ON codesync.projects TO codesync_app;
GRANT SELECT, INSERT, DELETE ON codesync.project_members TO codesync_app;
GRANT UPDATE (role, updated_at) ON codesync.project_members TO codesync_app;
GRANT SELECT, INSERT ON codesync.milestones TO codesync_app;
GRANT UPDATE (title, due_date, status, updated_at) ON codesync.milestones TO codesync_app;
