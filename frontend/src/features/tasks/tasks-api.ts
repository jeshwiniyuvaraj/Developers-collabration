import { z } from "zod";
import { api, apiEmpty } from "../../services/api";

const id = z.uuid();
const date = z.iso.date();
const timestamp = z.iso.datetime();
const version = z.number().int().positive();
export const taskStatus = z.enum(["backlog", "todo", "in_progress", "done"]);
export const taskPriority = z.enum(["low", "medium", "high"]);
export const sprintStatus = z.enum(["planned", "active", "closed"]);
export type Status = z.infer<typeof taskStatus>;
export type Priority = z.infer<typeof taskPriority>;
export const statusLabel: Record<Status, string> = {
  backlog: "Backlog",
  todo: "Todo",
  in_progress: "In Progress",
  done: "Done",
};
export const priorityLabel: Record<Priority, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
};
export const sprintLabel = {
  planned: "Planned",
  active: "Active",
  closed: "Closed",
};
const scope = { project_id: id, workspace_id: id };
const base = {
  ...scope,
  id,
  version,
  created_by: id,
  created_at: timestamp,
  updated_at: timestamp,
};
const task = z.object({
  ...base,
  title: z.string(),
  description: z.string().nullable(),
  assignee_id: id.nullable(),
  sprint_id: id.nullable(),
  status: taskStatus,
  priority: taskPriority,
  due_date: date.nullable(),
  actions: z.object({
    edit_details: z.boolean(),
    assign: z.boolean(),
    edit_schedule_priority: z.boolean(),
    move_status: z.boolean(),
    reorder: z.boolean(),
    move_sprint: z.boolean(),
    delete: z.boolean(),
    view_events: z.boolean(),
  }),
});
const sprint = z.object({
  ...base,
  name: z.string(),
  start_date: date,
  end_date: date,
  status: sprintStatus,
  closed_at: timestamp.nullable(),
  progress: z.object({
    completed_task_count: z.number().int().nonnegative(),
    total_eligible_task_count: z.number().int().nonnegative(),
    basis: z.enum(["current", "at_closure"]),
    as_of: timestamp,
  }),
  actions: z.object({
    edit: z.boolean(),
    activate: z.boolean(),
    close: z.boolean(),
  }),
});
const event = z.object({
  id,
  project_id: id,
  task_id: id,
  actor_id: id,
  old_status: taskStatus,
  new_status: taskStatus,
  task_version: version,
  created_at: timestamp,
});
const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), next_cursor: z.string().nullable() });
const taskPage = page(task).extend({
  actions: z.object({ create_task: z.boolean() }),
});
const sprintPage = page(sprint).extend({
  actions: z.object({ create_sprint: z.boolean() }),
});
export type Task = z.infer<typeof task>;
export type Sprint = z.infer<typeof sprint>;
export type TaskPage = z.infer<typeof taskPage>;
export type Scope = z.infer<z.ZodObject<typeof scope>>;
export type Placement =
  | { kind: "first" | "last" }
  | { kind: "between"; before_id: string; after_id: string };
export type TaskDraft = Pick<
  Task,
  "title" | "description" | "assignee_id" | "priority" | "due_date"
>;
export type TaskPatch = Partial<
  TaskDraft & Pick<Task, "status" | "sprint_id"> & { placement: Placement }
>;
export type SprintDraft = Pick<Sprint, "name" | "start_date" | "end_date">;

function query(params: Record<string, string | undefined>) {
  const result = new URLSearchParams();
  for (const [key, value] of Object.entries(params))
    if (value !== undefined && value !== "") result.set(key, value);
  return result.size ? "?" + result : "";
}
const item = (kind: "tasks" | "sprints", id: string) =>
  "/" + kind + "/" + encodeURIComponent(id);
export const taskPath = (scope?: Scope, id?: string) =>
  (id ? item("tasks", id) : "/tasks") +
  query({ workspace: scope?.workspace_id, project: scope?.project_id });
export const boardPath = (scope: Scope, sprint?: string) =>
  taskPath(scope) + (sprint ? "&sprint=" + encodeURIComponent(sprint) : "");

export const tasksApi = {
  list: async (
    scope: Scope,
    filters: Record<string, string>,
    cursor: string | undefined,
    signal: AbortSignal,
  ) => {
    let serverDay: string | undefined;
    const result = await api(
      "/tasks" + query({ ...scope, ...filters, cursor }),
      taskPage,
      {
        signal,
        onHeaders: (headers) => {
          const value = Date.parse(headers.get("Date") ?? "");
          if (Number.isFinite(value))
            serverDay = new Date(value).toISOString().slice(0, 10);
        },
      },
    );
    return { ...result, serverDay };
  },
  task: (id: string, signal: AbortSignal) =>
    api(item("tasks", id), task, { signal }),
  create: (
    scope: Scope,
    fields: TaskDraft & { status: "backlog" | "todo" },
    signal: AbortSignal,
  ) =>
    api("/tasks", task, {
      method: "POST",
      body: { ...scope, ...fields },
      signal,
    }),
  patch: (current: Task, fields: TaskPatch, signal: AbortSignal) =>
    api(item("tasks", current.id), task, {
      method: "PATCH",
      body: { ...fields, version: current.version },
      signal,
    }),
  delete: (task: Task, signal: AbortSignal) =>
    apiEmpty(
      item("tasks", task.id) + query({ version: String(task.version) }),
      { method: "DELETE", signal },
    ),
  events: (id: string, cursor: string | undefined, signal: AbortSignal) =>
    api(item("tasks", id) + "/events" + query({ cursor }), page(event), {
      signal,
    }),
  sprints: (scope: Scope, cursor: string | undefined, signal: AbortSignal) =>
    api("/sprints" + query({ ...scope, cursor }), sprintPage, { signal }),
  sprint: (id: string, signal: AbortSignal) =>
    api(item("sprints", id), sprint, { signal }),
  createSprint: (scope: Scope, fields: SprintDraft, signal: AbortSignal) =>
    api("/sprints", sprint, {
      method: "POST",
      body: { ...scope, ...fields },
      signal,
    }),
  editSprint: (
    current: Sprint,
    fields: Partial<SprintDraft> & { status?: "active" },
    signal: AbortSignal,
  ) =>
    api(item("sprints", current.id), sprint, {
      method: "PATCH",
      body: { ...fields, version: current.version },
      signal,
    }),
  closeSprint: (current: Sprint, signal: AbortSignal) =>
    api(item("sprints", current.id) + "/close", sprint, {
      method: "POST",
      body: { version: current.version },
      signal,
    }),
};
