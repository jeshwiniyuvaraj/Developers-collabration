import { z } from "zod";
import { api, apiEmpty } from "../../services/api";

const id = z.uuid();
const date = z.iso.date();
const time = z.iso.datetime();
export const projectStatus = z.enum([
  "planned",
  "in_progress",
  "on_hold",
  "completed",
]);
export const milestoneStatus = z.enum(["planned", "in_progress", "completed"]);
export const projectRole = z.enum(["lead", "member"]);
export const archiveFilter = z.enum(["active", "archived", "all"]);
const summary = z.object({
  id,
  workspace_id: id,
  name: z.string(),
  deadline: date.nullable(),
  status: projectStatus,
  archive_state: z.enum(["active", "archived"]),
  archived_at: time.nullable(),
  created_at: time,
  updated_at: time,
});
const project = summary.extend({ description: z.string().nullable() });
const progress = z.discriminatedUnion("state", [
  z.object({ state: z.literal("unavailable") }),
  z
    .object({
      state: z.literal("available"),
      completed_task_count: z.number().int().nonnegative(),
      total_eligible_task_count: z.number().int().nonnegative(),
      percentage: z.number().min(0).max(100).nullable(),
      as_of: time,
    })
    .refine(
      (value) =>
        value.completed_task_count <= value.total_eligible_task_count &&
        (value.total_eligible_task_count === 0) === (value.percentage === null),
    ),
]);
const detail = project.extend({
  progress,
  actions: z.object({
    edit: z.boolean(),
    archive: z.boolean(),
    manage_milestones: z.boolean(),
    manage_members: z.boolean(),
    manage_leads: z.boolean(),
  }),
});
const member = z.object({
  user_id: id,
  display_name: z.string(),
  role: projectRole,
  assigned_at: time,
  updated_at: time,
});
const milestone = z.object({
  id,
  project_id: id,
  title: z.string(),
  due_date: date,
  status: milestoneStatus,
  created_at: time,
  updated_at: time,
});
const page = <T extends z.ZodType>(schema: T) =>
  z.object({ items: z.array(schema), next_cursor: z.string().nullable() });

export type ProjectDetail = z.infer<typeof detail> & { serverDay?: string };
export type ProjectMember = z.infer<typeof member>;
export type Milestone = z.infer<typeof milestone>;
export type ProjectStatus = z.infer<typeof projectStatus>;
export type MilestoneStatus = z.infer<typeof milestoneStatus>;
export type ProjectRole = z.infer<typeof projectRole>;
export type ProjectFields = {
  name: string;
  description: string | null;
  deadline: string | null;
  status: ProjectStatus;
};
export type MilestoneFields = {
  title: string;
  due_date: string;
  status: MilestoneStatus;
};

function query(params: Record<string, string | undefined>) {
  const result = new URLSearchParams();
  for (const [key, value] of Object.entries(params))
    if (value) result.set(key, value);
  return result.size ? `?${result}` : "";
}
const path = (projectId: string) =>
  `/projects/${encodeURIComponent(projectId)}`;
const memberPath = (projectId: string, user: string) =>
  `${path(projectId)}/members/${encodeURIComponent(user)}`;
const milestonePath = (milestoneId: string) =>
  `/milestones/${encodeURIComponent(milestoneId)}`;
export const projectsPath = (
  workspace?: string,
  projectId?: string,
  section?: string,
) =>
  `${projectId ? path(projectId) : "/projects"}${section ? `/${section}` : ""}${query({ workspace })}`;

async function datedRead<T>(
  url: string,
  schema: z.ZodType<T>,
  signal: AbortSignal,
) {
  let timestamp = Number.NaN;
  const data = await api(url, schema, {
    signal,
    onHeaders: (headers) => {
      timestamp = Date.parse(headers.get("Date") ?? "");
    },
  });
  const serverDay = Number.isFinite(timestamp)
    ? new Date(timestamp).toISOString().slice(0, 10)
    : undefined;
  return { data, serverDay };
}

export const projectsApi = {
  list: (
    workspace_id: string,
    filters: Record<string, string>,
    cursor: string | undefined,
    signal: AbortSignal,
  ) =>
    datedRead(
      `/projects${query({ ...filters, workspace_id, cursor })}`,
      page(summary),
      signal,
    ).then(({ data, serverDay }) => ({
      ...data,
      items: data.items.map((item) => ({ ...item, serverDay })),
    })),
  detail: async (
    projectId: string,
    signal: AbortSignal,
  ): Promise<ProjectDetail> => {
    const { data, serverDay } = await datedRead(
      path(projectId),
      detail,
      signal,
    );
    return serverDay ? { ...data, serverDay } : data;
  },
  create: (
    workspace_id: string,
    fields: Omit<ProjectFields, "status">,
    signal: AbortSignal,
  ) =>
    api("/projects", project, {
      method: "POST",
      body: { ...fields, workspace_id },
      signal,
    }),
  update: (
    projectId: string,
    body: Partial<ProjectFields>,
    signal: AbortSignal,
  ) => api(path(projectId), project, { method: "PATCH", body, signal }),
  archive: (projectId: string, signal: AbortSignal) =>
    api(`${path(projectId)}/archive`, project, { method: "POST", signal }),
  members: (
    projectId: string,
    cursor: string | undefined,
    signal: AbortSignal,
    limit?: number,
  ) =>
    api(
      `${path(projectId)}/members${query({ cursor, limit: limit?.toString() })}`,
      page(member),
      {
        signal,
      },
    ),
  assign: (
    projectId: string,
    member_id: string,
    role: ProjectRole,
    signal: AbortSignal,
  ) =>
    api(`${path(projectId)}/members`, member, {
      method: "POST",
      body: { member_id, role },
      signal,
    }),
  changeRole: (
    projectId: string,
    user: string,
    role: ProjectRole,
    signal: AbortSignal,
  ) =>
    api(memberPath(projectId, user), member, {
      method: "PATCH",
      body: { role },
      signal,
    }),
  remove: (projectId: string, user: string, signal: AbortSignal) =>
    apiEmpty(memberPath(projectId, user), { method: "DELETE", signal }),
  milestones: (
    projectId: string,
    cursor: string | undefined,
    signal: AbortSignal,
    limit?: number,
  ) =>
    api(
      `${path(projectId)}/milestones${query({ cursor, limit: limit?.toString() })}`,
      page(milestone),
      {
        signal,
      },
    ),
  milestone: (milestoneId: string, signal: AbortSignal) =>
    api(milestonePath(milestoneId), milestone, { signal }),
  createMilestone: (
    projectId: string,
    body: Omit<MilestoneFields, "status">,
    signal: AbortSignal,
  ) =>
    api(`${path(projectId)}/milestones`, milestone, {
      method: "POST",
      body,
      signal,
    }),
  updateMilestone: (
    milestoneId: string,
    body: Partial<MilestoneFields>,
    signal: AbortSignal,
  ) =>
    api(milestonePath(milestoneId), milestone, {
      method: "PATCH",
      body,
      signal,
    }),
};
