import { useCallback, useMemo, useState } from "react";
import type { FormEvent } from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { z } from "zod";
import {
  Field,
  Notice,
  useSubmission,
  value,
} from "../../components/common/form";
import { useResource } from "../../components/common/use-resource";
import { ApiError } from "../../services/api";
import { projectsApi, projectsPath } from "../projects/projects-api";
import { ReadError } from "../projects/project-list-page";
import {
  Confirm,
  dateLabel,
  PagedItems,
  Search,
  SelectField,
} from "../workspaces/workspace-controls";
import { WorkspaceSwitcher } from "../workspaces/workspace-switcher";
import { TaskBoard } from "./task-board";
import { RosterField, TaskForm } from "./task-fields";
import { SelectedSprint, SprintPanel } from "./sprint-controls";
import {
  boardPath,
  priorityLabel,
  statusLabel,
  taskPath,
  taskPriority,
  taskStatus,
  tasksApi,
} from "./tasks-api";
import type { Scope, Sprint, Task, TaskPatch } from "./tasks-api";
import "./tasks.css";

const uuid = z.uuid();
function scopeId(value: string | null | undefined) {
  const parsed = uuid.safeParse(value);
  return parsed.success ? parsed.data.toLowerCase() : undefined;
}
const workspacePath = (workspace: string) =>
  "/tasks?workspace=" + encodeURIComponent(workspace);
const filterKeys = [
  "q",
  "status",
  "priority",
  "assignee_id",
  "due_from",
  "due_to",
] as const;

function ProjectPicker({ workspace }: { workspace: string }) {
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      projectsApi.list(workspace, { archive_state: "all" }, cursor, signal),
    [workspace],
  );
  return (
    <section className="tile workspace-flow">
      <h2>Choose a project</h2>
      <PagedItems
        load={load}
        empty="No visible projects in this workspace."
        render={(items) => (
          <ul className="workspace-rows">
            {items.map((item) => (
              <li className="workspace-row" key={item.id}>
                <Link
                  to={taskPath({
                    project_id: item.id,
                    workspace_id: workspace,
                  })}
                >
                  {item.name}
                </Link>
                {item.archive_state === "archived" && <span>Archived</span>}
              </li>
            ))}
          </ul>
        )}
      />
    </section>
  );
}

function TaskFilters({
  project,
  view,
  sprint,
}: {
  project: string;
  view: "board" | "list";
  sprint: string;
}) {
  const [params, setParams] = useSearchParams();
  const [error, setError] = useState("");
  function update(key: string, value: string) {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (value) next.set(key, value);
      else next.delete(key);
      if (key === "view" && value === "board" && next.get("sprint") === "all")
        next.delete("sprint");
      return next;
    });
  }
  function dates(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const from = value(form, "due_from");
    const to = value(form, "due_to");
    if (from && to && from > to) {
      setError("Enter an end date on or after the start date.");
      return;
    }
    setError("");
    setParams((current) => {
      const next = new URLSearchParams(current);
      for (const [key, date] of [
        ["due_from", from],
        ["due_to", to],
      ] as const) {
        if (date) next.set(key, date);
        else next.delete(key);
      }
      return next;
    });
  }
  return (
    <section className="tile workspace-flow" aria-label="Task filters">
      <Search label="Search task titles" />
      <div className="task-filters">
        <SelectField
          label="View"
          value={view}
          onChange={(event) => update("view", event.currentTarget.value)}
        >
          <option value="board">Kanban board</option>
          <option value="list">Task list</option>
        </SelectField>
        <SelectField
          label="Status filter"
          value={params.get("status") ?? ""}
          onChange={(event) => update("status", event.currentTarget.value)}
        >
          <option value="">All statuses</option>
          {taskStatus.options.map((status) => (
            <option key={status} value={status}>
              {statusLabel[status]}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Priority filter"
          value={params.get("priority") ?? ""}
          onChange={(event) => update("priority", event.currentTarget.value)}
        >
          <option value="">Any priority</option>
          {taskPriority.options.map((priority) => (
            <option key={priority} value={priority}>
              {priorityLabel[priority]}
            </option>
          ))}
        </SelectField>
        {view === "list" && (
          <SelectField
            label="Task scope"
            value={sprint}
            onChange={(event) =>
              update("sprint", event.currentTarget.value || "all")
            }
          >
            <option value="">All sprint scopes</option>
            <option value="backlog">Unscheduled backlog</option>
            {sprint && sprint !== "backlog" && (
              <option value={sprint}>Selected sprint</option>
            )}
          </SelectField>
        )}
      </div>
      <details>
        <summary>Assignee filter</summary>
        <RosterField
          project={project}
          selected={params.get("assignee_id") ?? ""}
          onChange={(id) => update("assignee_id", id)}
          filter
        />
      </details>
      <form className="task-filters" onSubmit={dates}>
        <Field
          key={`from:${params.get("due_from")}`}
          name="due_from"
          label="Due from"
          type="date"
          defaultValue={params.get("due_from") ?? ""}
        />
        <Field
          key={`to:${params.get("due_to")}`}
          name="due_to"
          label="Due to"
          type="date"
          defaultValue={params.get("due_to") ?? ""}
        />
        <button type="submit" className="secondary">
          Apply due dates
        </button>
      </form>
      {error && <Notice error>{error}</Notice>}
    </section>
  );
}

function ProjectTasks({ scope }: { scope: Scope }) {
  const [params] = useSearchParams();
  const view = params.get("view") === "list" ? "list" : "board";
  const selector = params.get("sprint");
  const sprint =
    selector === "all" && view === "list"
      ? ""
      : (scopeId(selector) ?? "backlog");
  const selected = scopeId(sprint);
  const [change, setChange] = useState(0);
  const [reconciled, setReconciled] = useState<Sprint>();
  const [revision, setRevision] = useState(0);
  const refreshPlanning = useCallback(
    () => setChange((value) => value + 1),
    [],
  );
  const loadProject = useCallback(
    (signal: AbortSignal) => projectsApi.detail(scope.project_id, signal),
    [scope.project_id],
  );
  const { resource, retry } = useResource(loadProject);
  const loadSprint = useCallback(
    async (signal: AbortSignal) => {
      if (!selected) return null;
      const current = await tasksApi.sprint(selected, signal);
      if (
        current.workspace_id !== scope.workspace_id ||
        current.project_id !== scope.project_id
      )
        throw new ApiError("SPRINT_NOT_FOUND", "This sprint is unavailable.");
      return current;
    },
    // A committed task move can change progress while the sprint ID stays the same.
    [selected, scope, change],
  );
  const sprintResource = useResource(loadSprint);
  const filters = useMemo(() => {
    const active: Record<string, string> = {};
    for (const key of filterKeys) {
      const value = params.get(key);
      if (value) active[key] = value;
    }
    return active;
  }, [params]);
  const filterKey = JSON.stringify(filters);
  const refreshSprint = sprintResource.retry;
  const currentSprint =
    reconciled?.id === selected
      ? reconciled
      : sprintResource.resource.state === "ready" &&
          sprintResource.resource.data?.id === selected
        ? sprintResource.resource.data
        : undefined;
  function taskChanged() {
    setReconciled(undefined);
    refreshPlanning();
  }
  function sprintChanged(current?: Sprint) {
    setReconciled(current);
    if (!current) refreshSprint();
    setRevision((value) => value + 1);
    refreshPlanning();
  }
  function sprintLink(id?: string) {
    const next = new URLSearchParams(params);
    if (id) next.set("sprint", id);
    else next.delete("sprint");
    return "/tasks?" + next.toString();
  }
  if (resource.state === "loading")
    return <p role="status">Loading project…</p>;
  if (
    resource.state === "error" ||
    resource.data.workspace_id !== scope.workspace_id
  )
    return (
      <ReadError
        message="This project is unavailable in the selected workspace."
        retry={retry}
      />
    );
  const project = resource.data;
  return (
    <>
      <header className="heading-row workspace-heading">
        <div>
          <h1>Tasks and sprints</h1>
          <Link to={projectsPath(scope.workspace_id, scope.project_id)}>
            {project.name}
          </Link>
        </div>
        <div className="workspace-actions">
          <Link to={workspacePath(scope.workspace_id)}>Switch project</Link>
          <WorkspaceSwitcher
            selected={scope.workspace_id}
            destination={workspacePath}
          />
        </div>
      </header>
      {project.archive_state === "archived" && (
        <p role="status">Archived project · read only</p>
      )}
      <SprintPanel
        key={change}
        scope={scope}
        selected={sprint}
        destination={sprintLink}
      />
      {selected && currentSprint && (
        <SelectedSprint
          key={currentSprint.id}
          sprint={currentSprint}
          reconcile={sprintChanged}
        />
      )}
      {selected &&
        !currentSprint &&
        (sprintResource.resource.state === "error" ? (
          <ReadError
            message={sprintResource.resource.error}
            retry={refreshSprint}
          />
        ) : (
          <p role="status">Loading sprint…</p>
        ))}
      <TaskFilters project={scope.project_id} view={view} sprint={sprint} />
      {filters.status && !taskStatus.safeParse(filters.status).success ? (
        <Notice error>Choose an available task status.</Notice>
      ) : (
        (!selected || currentSprint) && (
          <TaskBoard
            key={`${view}:${sprint}:${filterKey}:${revision}`}
            scope={scope}
            view={view}
            sprint={sprint}
            filters={filters}
            canWrite={
              project.archive_state === "active" &&
              currentSprint?.status !== "closed"
            }
            changed={taskChanged}
          />
        )
      )}
    </>
  );
}

function SelectedWorkspace({
  workspace,
  project,
}: {
  workspace: string;
  project?: string;
}) {
  const scope = useMemo(
    () =>
      project ? { workspace_id: workspace, project_id: project } : undefined,
    [workspace, project],
  );
  if (scope) return <ProjectTasks scope={scope} />;
  return (
    <>
      <header className="heading-row workspace-heading">
        <h1>Tasks and sprints</h1>
        <WorkspaceSwitcher selected={workspace} destination={workspacePath} />
      </header>
      <ProjectPicker workspace={workspace} />
    </>
  );
}
export function TasksPage() {
  const [params] = useSearchParams();
  const workspace = scopeId(params.get("workspace"));
  const project = scopeId(params.get("project"));
  return (
    <div className="workspace-flow tasks-shell">
      {workspace ? (
        <SelectedWorkspace
          key={workspace + ":" + (project ?? "")}
          workspace={workspace}
          project={project}
        />
      ) : (
        <>
          <h1>Tasks and sprints</h1>
          <WorkspaceSwitcher destination={workspacePath} />
        </>
      )}
    </div>
  );
}

function SprintTransfer({
  task,
  save,
}: {
  task: Task;
  save: (sprint: string | null, signal: AbortSignal) => Promise<void>;
}) {
  const submission = useSubmission();
  const [selected, setSelected] = useState(task.sprint_id ?? "");
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      tasksApi.sprints(
        { workspace_id: task.workspace_id, project_id: task.project_id },
        cursor,
        signal,
      ),
    [task.workspace_id, task.project_id],
  );
  function picker(items: Sprint[]) {
    return (
      <SelectField
        label="Destination sprint"
        value={selected}
        onChange={(event) => setSelected(event.currentTarget.value)}
      >
        <option value="">Unscheduled backlog</option>
        {selected && !items.some((item) => item.id === selected) && (
          <option value={selected}>Selected sprint</option>
        )}
        {items
          .filter((item) => item.status !== "closed")
          .map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} · {item.start_date}
            </option>
          ))}
      </SelectField>
    );
  }
  return (
    <section className="tile workspace-flow">
      <h2>Sprint placement</h2>
      <PagedItems
        load={load}
        empty="No sprints on this page."
        render={picker}
      />
      {task.sprint_id && (
        <button
          type="button"
          className="secondary"
          disabled={submission.pending}
          onClick={() => void submission.run((signal) => save(null, signal))}
        >
          Return to unscheduled backlog
        </button>
      )}
      <button
        type="button"
        disabled={submission.pending || selected === (task.sprint_id ?? "")}
        onClick={() =>
          void submission.run((signal) => save(selected || null, signal))
        }
      >
        Move to selected sprint
      </button>
      {submission.error && <Notice error>{submission.error}</Notice>}
    </section>
  );
}

function History({ task }: { task: string }) {
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      tasksApi.events(task, cursor, signal),
    [task],
  );
  return (
    <section className="tile workspace-flow">
      <h2>Status history</h2>
      <PagedItems
        load={load}
        empty="There are no recorded status changes."
        render={(events) => (
          <ul className="workspace-rows">
            {events.map((item) => (
              <li key={item.id} className="workspace-row">
                <strong>
                  {statusLabel[item.old_status]} →{" "}
                  {statusLabel[item.new_status]}
                </strong>
                <time dateTime={item.created_at}>
                  {dateLabel(item.created_at)}
                </time>
                <small>Actor ID {item.actor_id}</small>
              </li>
            ))}
          </ul>
        )}
      />
    </section>
  );
}

function AssigneeName({ project, user }: { project: string; user: string }) {
  const load = useCallback(
    async (signal: AbortSignal) => {
      const page = await projectsApi.members(project, undefined, signal, 100);
      return page.items.find((item) => item.user_id === user)?.display_name;
    },
    [project, user],
  );
  const { resource } = useResource(load);
  if (resource.state === "loading")
    return <span role="status">Loading assignee…</span>;
  return resource.state === "ready" && resource.data
    ? resource.data
    : "Assigned member (name unavailable)";
}

function TaskDetail({
  id,
  workspace,
  project,
}: {
  id: string;
  workspace?: string;
  project?: string;
}) {
  const navigate = useNavigate();
  const [confirmed, setConfirmed] = useState<Task>();
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState("");
  const load = useCallback(
    async (signal: AbortSignal) => {
      const task = await tasksApi.task(id, signal);
      if (
        (workspace && task.workspace_id !== workspace) ||
        (project && task.project_id !== project)
      )
        throw new ApiError("TASK_NOT_FOUND", "This task is unavailable.");
      return task;
    },
    [id, workspace, project],
  );
  const { resource, retry } = useResource(load);
  if (resource.state === "loading") return <p role="status">Loading task…</p>;
  if (resource.state === "error")
    return <ReadError message={resource.error} retry={retry} />;
  const task = confirmed ?? resource.data;
  const { actions } = task;
  async function reconcile(signal: AbortSignal) {
    try {
      const fresh = await load(signal);
      if (!signal.aborted) setConfirmed(fresh);
    } catch (cause) {
      if (
        !signal.aborted &&
        cause instanceof ApiError &&
        cause.code === "TASK_NOT_FOUND"
      ) {
        setConfirmed(undefined);
        retry();
      }
    }
  }
  async function patch(fields: TaskPatch, signal: AbortSignal) {
    try {
      const next = Object.keys(fields).length
        ? await tasksApi.patch(task, fields, signal)
        : task;
      if (!signal.aborted) {
        setConfirmed(next);
        setEditing(false);
        setMessage("Task saved.");
      }
    } catch (cause) {
      await reconcile(signal);
      throw cause;
    }
  }
  return (
    <div className="workspace-flow tasks-shell">
      <header className="heading-row">
        <div>
          <h1>{task.title}</h1>
          <Link to={boardPath(task, task.sprint_id ?? undefined)}>
            Back to task board
          </Link>
        </div>
        {actions.edit_details && !editing && (
          <button onClick={() => setEditing(true)} type="button">
            Edit task
          </button>
        )}
      </header>
      {message && <p role="status">{message}</p>}
      <section className="tile workspace-flow" aria-label="Task information">
        <h2>Task details</h2>
        <p className="task-description">
          {task.description ?? "No description."}
        </p>
        <dl className="project-metadata">
          <dt>Status</dt>
          <dd>{statusLabel[task.status]}</dd>
          <dt>Priority</dt>
          <dd>{priorityLabel[task.priority]}</dd>
          <dt>Due date</dt>
          <dd>
            {task.due_date ? (
              <time dateTime={task.due_date}>{task.due_date}</time>
            ) : (
              "No due date"
            )}
          </dd>
          <dt>Assignee</dt>
          <dd>
            {task.assignee_id ? (
              <AssigneeName
                key={task.assignee_id}
                project={task.project_id}
                user={task.assignee_id}
              />
            ) : (
              "Unassigned"
            )}
          </dd>
          <dt>Version</dt>
          <dd>{task.version}</dd>
        </dl>
        {!actions.edit_details && <p>Read only</p>}
      </section>
      {editing && actions.edit_details && (
        <TaskForm
          task={task}
          project={task.project_id}
          onCancel={() => setEditing(false)}
          onSave={(draft, signal) => {
            const fields: TaskPatch = {};
            if (actions.edit_details && draft.title !== task.title)
              fields.title = draft.title;
            if (actions.edit_details && draft.description !== task.description)
              fields.description = draft.description;
            if (actions.assign && draft.assignee_id !== task.assignee_id)
              fields.assignee_id = draft.assignee_id;
            if (
              actions.edit_schedule_priority &&
              draft.due_date !== task.due_date
            )
              fields.due_date = draft.due_date;
            if (
              actions.edit_schedule_priority &&
              draft.priority !== task.priority
            )
              fields.priority = draft.priority;
            if (actions.move_status && draft.status !== task.status)
              fields.status = draft.status;
            return patch(fields, signal);
          }}
        />
      )}
      {actions.move_sprint && !editing && (
        <SprintTransfer
          key={task.sprint_id ?? "backlog"}
          task={task}
          save={(sprint, signal) => patch({ sprint_id: sprint }, signal)}
        />
      )}
      {actions.delete && !editing && (
        <Confirm
          label="Delete task"
          subject={task.title}
          description="The task will leave the board and current progress. Its transition history will be retained."
          action={async (signal) => {
            try {
              await tasksApi.delete(task, signal);
              if (!signal.aborted)
                void navigate(boardPath(task, task.sprint_id ?? undefined), {
                  replace: true,
                });
            } catch (cause) {
              await reconcile(signal);
              throw cause;
            }
          }}
        />
      )}
      {actions.view_events && <History key={task.version} task={task.id} />}
    </div>
  );
}

export function TaskDetailPage() {
  const id = scopeId(useParams().id);
  const [params] = useSearchParams();
  const workspace = scopeId(params.get("workspace"));
  const project = scopeId(params.get("project"));
  return id ? (
    <TaskDetail
      key={[id, workspace, project].join(":")}
      id={id}
      workspace={workspace}
      project={project}
    />
  ) : (
    <Notice error>This task is unavailable.</Notice>
  );
}
