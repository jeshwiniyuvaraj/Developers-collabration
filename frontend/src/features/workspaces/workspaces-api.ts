import { z } from "zod";
import { api, apiEmpty } from "../../services/api";

const id = z.uuid();
const time = z.iso.datetime({ offset: true });
const role = z.enum(["owner", "admin", "member"]);
const inviteRole = z.enum(["admin", "member"]);
export const workspace = z.object({
  id,
  name: z.string(),
  slug: z.string(),
  role,
  can_create_project: z.boolean().optional(),
});
const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), next_cursor: z.string().nullable() });
const member = z.object({
  user_id: id,
  display_name: z.string(),
  role,
  joined_at: time,
});
const team = z.object({
  id,
  workspace_id: id,
  name: z.string(),
  description: z.string().nullable(),
});
const invite = z.object({
  id,
  workspace_id: id,
  email: z.email(),
  role: inviteRole,
  status: z.enum(["pending", "accepted", "declined", "expired", "revoked"]),
  issued_at: time,
  expires_at: time,
  resolved_at: time.nullable(),
});
const activity = z.object({
  id,
  type: z.string(),
  actor_id: id,
  target_id: id.nullable(),
  occurred_at: time,
  summary: z.string(),
});
const workspaceActivity = workspace.extend({ activity: page(activity) });
const delivery = z.object({
  invitation: invite,
  delivery_status: z.enum(["submitted", "failed", "unconfirmed"]),
});
const transfer = z.object({
  incoming_owner: z.object({ user_id: id, role: z.literal("owner") }),
  outgoing_owner: z.object({ user_id: id, role: z.literal("admin") }),
});
const resolution = z.discriminatedUnion("status", [
  z.object({ status: z.literal("accepted"), workspace }),
  z.object({ status: z.literal("declined") }),
]);

export type Workspace = z.infer<typeof workspace>;
export type Member = z.infer<typeof member>;
export type Team = z.infer<typeof team>;
export type Invitation = z.infer<typeof invite>;
export type DeliveryStatus = z.infer<typeof delivery>["delivery_status"];
export type Role = z.infer<typeof role>;
export type InviteRole = z.infer<typeof inviteRole>;
export type Page<T> = { items: T[]; next_cursor: string | null };

function query(values: Record<string, string | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values))
    if (value) params.set(key, value);
  return params.size ? `?${params}` : "";
}
export const workspacePath = (workspaceId: string) =>
  `/workspaces/${workspaceId}`;
const teamPath = (workspaceId: string, teamId: string) =>
  `${workspacePath(workspaceId)}/teams/${teamId}`;
type TeamInput = { name: string; description: string | null };
type WorkspaceInput = { name: string; slug: string };

export const workspaceApi = {
  list: (q: string, cursor: string | undefined, signal: AbortSignal) =>
    api(`/workspaces${query({ q, cursor })}`, page(workspace), { signal }),
  details: (id: string, signal: AbortSignal) =>
    api(workspacePath(id), workspace, { signal }),
  activity: (id: string, cursor: string | undefined, signal: AbortSignal) =>
    api(
      `${workspacePath(id)}${query({ include: "activity", activity_cursor: cursor })}`,
      workspaceActivity,
      { signal },
    ).then((result) => result.activity),
  create: (body: WorkspaceInput, signal: AbortSignal) =>
    api("/workspaces", workspace, { method: "POST", body, signal }),
  update: (id: string, body: WorkspaceInput, signal: AbortSignal) =>
    api(workspacePath(id), workspace, { method: "PATCH", body, signal }),
  leave: (id: string, signal: AbortSignal) =>
    apiEmpty(`${workspacePath(id)}/leave`, { method: "POST", signal }),
  members: (
    id: string,
    role: Role | undefined,
    cursor: string | undefined,
    signal: AbortSignal,
  ) =>
    api(
      `${workspacePath(id)}/members${query({ cursor, role })}`,
      page(member),
      { signal },
    ),
  changeRole: (id: string, user: string, role: Role, signal: AbortSignal) =>
    api(`${workspacePath(id)}/members/${user}`, member, {
      method: "PATCH",
      body: { role },
      signal,
    }),
  transfer: (id: string, user: string, signal: AbortSignal) =>
    api(`${workspacePath(id)}/members/${user}`, transfer, {
      method: "PATCH",
      body: { action: "transfer_ownership" },
      signal,
    }),
  removeMember: (id: string, user: string, signal: AbortSignal) =>
    apiEmpty(`${workspacePath(id)}/members/${user}`, {
      method: "DELETE",
      signal,
    }),
  invites: (id: string, cursor: string | undefined, signal: AbortSignal) =>
    api(`${workspacePath(id)}/invitations${query({ cursor })}`, page(invite), {
      signal,
    }),
  issue: (id: string, email: string, role: InviteRole, signal: AbortSignal) =>
    api(`${workspacePath(id)}/invitations`, delivery, {
      method: "POST",
      body: { email, role },
      signal,
    }),
  resend: (id: string, signal: AbortSignal) =>
    api(`/invitations/${id}/resend`, delivery, { method: "POST", signal }),
  revoke: (id: string, signal: AbortSignal) =>
    api(`/invitations/${id}/revoke`, invite, { method: "POST", signal }),
  respond: (
    id: string,
    action: "accept" | "decline",
    token: string,
    signal: AbortSignal,
  ) =>
    api(`/invitations/${id}/${action}`, resolution, {
      method: "POST",
      body: { token },
      signal,
    }),
  teams: (
    id: string,
    q: string,
    cursor: string | undefined,
    signal: AbortSignal,
  ) =>
    api(`${workspacePath(id)}/teams${query({ q, cursor })}`, page(team), {
      signal,
    }),
  team: (id: string, teamId: string, signal: AbortSignal) =>
    api(teamPath(id, teamId), team, { signal }),
  createTeam: (id: string, body: TeamInput, signal: AbortSignal) =>
    api(`${workspacePath(id)}/teams`, team, { method: "POST", body, signal }),
  updateTeam: (
    id: string,
    teamId: string,
    body: TeamInput,
    signal: AbortSignal,
  ) => api(teamPath(id, teamId), team, { method: "PATCH", body, signal }),
  deleteTeam: (id: string, teamId: string, signal: AbortSignal) =>
    apiEmpty(teamPath(id, teamId), { method: "DELETE", signal }),
  teamMembers: (
    id: string,
    teamId: string,
    cursor: string | undefined,
    signal: AbortSignal,
  ) =>
    api(`${teamPath(id, teamId)}/members${query({ cursor })}`, page(member), {
      signal,
    }),
  addTeamMember: (
    id: string,
    teamId: string,
    user: string,
    signal: AbortSignal,
  ) =>
    api(`${teamPath(id, teamId)}/members`, member, {
      method: "POST",
      body: { user_id: user },
      signal,
    }),
  removeTeamMember: (
    id: string,
    teamId: string,
    user: string,
    signal: AbortSignal,
  ) =>
    apiEmpty(`${teamPath(id, teamId)}/members/${user}`, {
      method: "DELETE",
      signal,
    }),
};
