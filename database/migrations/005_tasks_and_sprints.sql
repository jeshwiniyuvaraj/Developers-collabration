CREATE TABLE codesync.sprints (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES codesync.projects(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  name text NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'planned',
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL REFERENCES codesync.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  closed_completed_task_count integer,
  closed_total_eligible_task_count integer,
  CONSTRAINT sprints_project_id_key UNIQUE (project_id, id),
  CONSTRAINT sprints_name_check CHECK (char_length(name) BETWEEN 2 AND 100 AND name = btrim(name)),
  CONSTRAINT sprints_dates_check CHECK (start_date >= DATE '0001-01-01' AND end_date <= DATE '9999-12-31' AND start_date <= end_date),
  CONSTRAINT sprints_status_check CHECK (status IN ('planned', 'active', 'closed')),
  CONSTRAINT sprints_version_check CHECK (version >= 1),
  CONSTRAINT sprints_timestamps_check CHECK (updated_at >= created_at),
  CONSTRAINT sprints_closure_check CHECK (
    (status = 'closed' AND closed_at IS NOT NULL AND closed_at BETWEEN created_at AND updated_at
      AND closed_completed_task_count IS NOT NULL AND closed_total_eligible_task_count IS NOT NULL
      AND closed_completed_task_count BETWEEN 0 AND closed_total_eligible_task_count)
    OR (status <> 'closed' AND closed_at IS NULL AND closed_completed_task_count IS NULL
      AND closed_total_eligible_task_count IS NULL)
  )
);
CREATE UNIQUE INDEX sprints_one_active_idx ON codesync.sprints (project_id) WHERE status = 'active';
CREATE INDEX sprints_page_idx ON codesync.sprints (project_id, start_date DESC, id DESC);

CREATE TABLE codesync.tasks (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES codesync.projects(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  sprint_id uuid,
  assignee_id uuid,
  created_by uuid NOT NULL REFERENCES codesync.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  title text NOT NULL,
  title_key text NOT NULL,
  description text,
  status text NOT NULL DEFAULT 'backlog',
  priority text NOT NULL DEFAULT 'medium',
  due_date date,
  order_scope text GENERATED ALWAYS AS (COALESCE(sprint_id::text, 'backlog')) STORED NOT NULL,
  position bigint,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT tasks_project_id_key UNIQUE (project_id, id),
  CONSTRAINT tasks_sprint_fk FOREIGN KEY (project_id, sprint_id)
    REFERENCES codesync.sprints(project_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT tasks_assignee_fk FOREIGN KEY (project_id, assignee_id)
    REFERENCES codesync.project_members(project_id, user_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT tasks_title_check CHECK (char_length(title) BETWEEN 2 AND 150 AND title = btrim(title)),
  CONSTRAINT tasks_description_check CHECK (char_length(description) BETWEEN 1 AND 3000),
  CONSTRAINT tasks_status_check CHECK (status IN ('backlog', 'todo', 'in_progress', 'done')),
  CONSTRAINT tasks_priority_check CHECK (priority IN ('low', 'medium', 'high')),
  CONSTRAINT tasks_due_date_check CHECK (due_date BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  CONSTRAINT tasks_position_check CHECK (
    (deleted_at IS NULL AND position IS NOT NULL AND position BETWEEN 1 AND 9007199254740991)
    OR (deleted_at IS NOT NULL AND position IS NULL)
  ),
  CONSTRAINT tasks_live_position_key UNIQUE (project_id, order_scope, status, position) DEFERRABLE INITIALLY IMMEDIATE,
  CONSTRAINT tasks_version_check CHECK (version >= 1),
  CONSTRAINT tasks_timestamps_check CHECK (updated_at >= created_at),
  CONSTRAINT tasks_deleted_check CHECK (deleted_at IS NULL OR (deleted_at BETWEEN created_at AND updated_at AND assignee_id IS NULL))
);
CREATE INDEX tasks_list_idx ON codesync.tasks (project_id, created_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX tasks_sprint_status_idx ON codesync.tasks (project_id, sprint_id, status, id) WHERE deleted_at IS NULL;
CREATE INDEX tasks_assignee_idx ON codesync.tasks (project_id, assignee_id, created_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX tasks_due_date_idx ON codesync.tasks (project_id, due_date, id) WHERE deleted_at IS NULL AND due_date IS NOT NULL;

CREATE TABLE codesync.task_events (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES codesync.users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  old_status text NOT NULL,
  new_status text NOT NULL,
  task_version integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT task_events_task_fk FOREIGN KEY (project_id, task_id)
    REFERENCES codesync.tasks(project_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT task_events_version_key UNIQUE (task_id, task_version),
  CONSTRAINT task_events_version_check CHECK (task_version >= 2),
  CONSTRAINT task_events_transition_check CHECK (
    old_status IN ('backlog', 'todo', 'in_progress', 'done')
    AND new_status IN ('backlog', 'todo', 'in_progress', 'done')
    AND old_status <> new_status
  )
);
CREATE INDEX task_events_history_idx ON codesync.task_events (project_id, task_id, created_at DESC, id DESC);
CREATE INDEX task_events_completion_idx ON codesync.task_events (project_id, created_at, task_id) WHERE new_status = 'done';

GRANT SELECT, INSERT ON codesync.sprints, codesync.tasks, codesync.task_events TO codesync_app;
GRANT UPDATE (name, start_date, end_date, status, version, updated_at, closed_at,
  closed_completed_task_count, closed_total_eligible_task_count) ON codesync.sprints TO codesync_app;
GRANT UPDATE (sprint_id, assignee_id, title, title_key, description, status, priority,
  due_date, position, version, updated_at, deleted_at) ON codesync.tasks TO codesync_app;
