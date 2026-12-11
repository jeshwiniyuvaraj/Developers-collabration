import type { PoolClient } from "pg";
import type { Config } from "../../config/env.ts";
import type { Audit } from "../../middleware/request.ts";
import type { Pagination, WorkspaceCursors } from "./workspaces.cursor.ts";
import {
  allow,
  conflict,
  denied,
  mapConstraint,
  mapDependency,
  missing,
  present,
} from "./workspaces.policy.ts";
import type { ActivityType, Workspace } from "./workspaces.repository.ts";
import { nameKey } from "./workspaces.schema.ts";
import type { Role } from "./workspaces.schema.ts";
import type {
  InvitationData,
  WorkspaceData,
  WorkspaceStore,
} from "./workspaces.store.ts";

type WorkspaceFields = { name?: string | undefined; slug?: string | undefined };
type TeamFields = {
  name?: string | undefined;
  description?: string | null | undefined;
};
type Search = Pagination & { q?: string | undefined };
type AccessChange = {
  workspace_id: string;
  user_id: string;
  kind: "joined" | "removed" | "role_changed";
};
type BeforeExit = (
  client: PoolClient,
  workspaceId: string,
  userId: string,
  actorId: string,
) => Promise<(() => void) | undefined>;

const summaries: Record<ActivityType, string> = {
  workspace_created: "Workspace created",
  workspace_updated: "Workspace settings updated",
  member_left: "Member left",
  member_removed: "Member removed",
  member_role_changed: "Workspace role changed",
  ownership_transferred: "Workspace ownership transferred",
  invitation_issued: "Invitation issued",
  invitation_reissued: "Invitation reissued",
  invitation_accepted: "Invitation accepted",
  invitation_declined: "Invitation declined",
  invitation_revoked: "Invitation revoked",
  team_created: "Team created",
  team_updated: "Team updated",
  team_deleted: "Team deleted",
  team_member_added: "Team member added",
  team_member_removed: "Team member removed",
};
const slugTaken = () =>
  conflict("SLUG_TAKEN", "Choose another workspace slug.");
const teamNameTaken = () =>
  conflict("TEAM_NAME_TAKEN", "Choose another team name.");

export class WorkspaceService {
  private readonly subscribers = new Set<
    (change: AccessChange) => void | Promise<void>
  >();
  private readonly store: WorkspaceStore;
  private readonly cursors: WorkspaceCursors;
  private readonly config: Pick<Config, "WORKSPACE_ACTIVITY_RETENTION_DAYS">;
  private readonly audit: Audit;
  private readonly beforeExit: BeforeExit | undefined;

  constructor(
    store: WorkspaceStore,
    cursors: WorkspaceCursors,
    config: Pick<Config, "WORKSPACE_ACTIVITY_RETENTION_DAYS">,
    audit: Audit,
    beforeExit?: BeforeExit,
  ) {
    this.store = store;
    this.cursors = cursors;
    this.config = config;
    this.audit = audit;
    this.beforeExit = beforeExit;
  }

  subscribe(listener: (change: AccessChange) => void | Promise<void>) {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  }

  publish(workspace_id: string, user_id: string, kind: AccessChange["kind"]) {
    for (const listener of this.subscribers)
      void Promise.resolve()
        .then(() => listener({ workspace_id, user_id, kind }))
        .catch(() => this.audit("workspace_access_notification_failed"));
  }

  currentMembership(id: string, user: string) {
    return this.store.workspaces.details(id, user);
  }

  private read<T>(
    user: string,
    id: string,
    work: (repo: WorkspaceData, workspace: Workspace) => Promise<T>,
  ) {
    return this.store.read(async (repo) => {
      return work(repo, present(await repo.details(id, user)));
    });
  }

  private write<T>(
    user: string,
    id: string,
    access: "member" | "manager" | "owner",
    work: (
      repo: WorkspaceData,
      invitations: InvitationData,
      workspace: Workspace,
      client: PoolClient,
    ) => Promise<T>,
  ) {
    return this.store.write(async (repo, invitations, client) => {
      allow(present(await repo.details(id, user)).role, access);
      if (!(await repo.lock(id))) throw missing();
      const workspace = present(await repo.details(id, user));
      allow(workspace.role, access);
      return work(repo, invitations, workspace, client);
    });
  }

  list(user: string, input: Search) {
    const repo = this.store.workspaces;
    const q = nameKey(input.q ?? "");
    return this.cursors.page(["workspaces", user, q], input, (after, limit) =>
      repo.list(user, q, after, limit),
    );
  }

  async create(user: string, name: string, slug: string) {
    const workspace = await this.store
      .write(async (repo) => {
        const id = await repo.create(user, name, slug);
        await repo.addMember(id, user, "owner");
        await repo.record(id, user, "workspace_created");
        return { id, name, slug, role: "owner" as const };
      })
      .catch((error: unknown) =>
        mapConstraint(error, "workspace_slug_unique", slugTaken()),
      );
    this.publish(workspace.id, user, "joined");
    return workspace;
  }

  details(user: string, id: string, activity?: Pagination) {
    return this.read(user, id, async (repo, workspace) => {
      if (!activity) return workspace;
      allow(workspace.role, "manager");
      const page = await this.cursors.page(
        ["activity", user, id],
        activity,
        async (after, limit) => {
          const rows = await repo.activity(
            id,
            this.config.WORKSPACE_ACTIVITY_RETENTION_DAYS,
            after,
            limit,
          );
          return rows.map(({ item, position }) => ({
            item: { ...item, summary: summaries[item.type] },
            position,
          }));
        },
      );
      return { ...workspace, activity: page };
    });
  }

  update(user: string, id: string, fields: WorkspaceFields) {
    return this.write(user, id, "owner", async (repo) => {
      await repo.update(id, fields);
      await repo.record(id, user, "workspace_updated");
      return present(await repo.details(id, user));
    }).catch((error: unknown) =>
      mapConstraint(error, "workspace_slug_unique", slugTaken()),
    );
  }

  members(
    user: string,
    id: string,
    input: Pagination & { role?: Role | undefined },
    team?: string,
  ) {
    return this.read(user, id, async (repo) => {
      if (team) present(await repo.team(id, team));
      const role = input.role ?? null;
      return this.cursors.page(
        ["members", user, id, team ?? "", role ?? ""],
        input,
        (after, limit) => repo.members(id, team ?? null, role, after, limit),
      );
    });
  }

  async changeMember(
    user: string,
    id: string,
    target: string,
    change: { role: Role } | { action: "transfer_ownership" },
  ) {
    const result = await this.write(
      user,
      id,
      "owner",
      async (repo, invitations) => {
        if (user === target) throw denied();
        const member = present(await repo.member(id, target));
        if ("action" in change) {
          const promote = member.role !== "owner";
          if (promote) await repo.changeRole(id, target, "owner");
          await repo.changeRole(id, user, "admin");
          await invitations.invalidate(id, user, "admin");
          await repo.record(id, user, "ownership_transferred", target);
          return {
            output: {
              incoming_owner: { user_id: target, role: "owner" as const },
              outgoing_owner: { user_id: user, role: "admin" as const },
            },
            changed: promote ? [target, user] : [user],
          };
        }
        if (member.role === change.role) return { output: member, changed: [] };
        if (member.role === "owner") await this.preserveOwner(repo, id, target);
        await repo.changeRole(id, target, change.role);
        await invitations.invalidate(id, target, change.role);
        await repo.record(id, user, "member_role_changed", target);
        return { output: { ...member, role: change.role }, changed: [target] };
      },
    );
    for (const member of result.changed)
      this.publish(id, member, "role_changed");
    return result.output;
  }

  private async preserveOwner(repo: WorkspaceData, id: string, target: string) {
    if (!(await repo.hasOtherOwner(id, target)))
      throw conflict(
        "LAST_OWNER",
        "The workspace must keep at least one Owner.",
      );
  }

  async exit(user: string, id: string, target: string, leaving: boolean) {
    const afterCommit = await this.write(
      user,
      id,
      leaving ? "member" : "owner",
      async (repo, invitations, _workspace, client) => {
        if (!leaving && user === target) throw denied();
        const member = present(await repo.member(id, target));
        if (member.role === "owner") await this.preserveOwner(repo, id, target);
        const publishChanges = await this.beforeExit?.(
          client,
          id,
          target,
          user,
        );
        await invitations.invalidate(id, target, null);
        await repo.removeMember(id, target);
        await repo.record(
          id,
          user,
          leaving ? "member_left" : "member_removed",
          target,
        );
        return publishChanges;
      },
    ).catch((error: unknown) =>
      mapDependency(
        error,
        conflict(
          "MEMBERSHIP_DEPENDENCY",
          "This membership has a protected dependency.",
        ),
      ),
    );
    this.publish(id, target, "removed");
    afterCommit?.();
  }

  teams(user: string, id: string, input: Search) {
    const q = nameKey(input.q ?? "");
    return this.read(user, id, (repo) =>
      this.cursors.page(["teams", user, id, q], input, (after, limit) =>
        repo.teams(id, q, after, limit),
      ),
    );
  }

  team(user: string, id: string, team: string) {
    return this.read(user, id, async (repo) =>
      present(await repo.team(id, team)),
    );
  }

  createTeam(
    user: string,
    id: string,
    name: string,
    description: string | null,
  ) {
    return this.write(user, id, "manager", async (repo) => {
      const team = await repo.createTeam(id, name, description);
      await repo.record(id, user, "team_created", team.id);
      return team;
    }).catch((error: unknown) =>
      mapConstraint(error, "team_name_unique", teamNameTaken()),
    );
  }

  updateTeam(user: string, id: string, team: string, fields: TeamFields) {
    return this.write(user, id, "manager", async (repo) => {
      present(await repo.team(id, team));
      const updated = await repo.updateTeam(id, team, fields);
      await repo.record(id, user, "team_updated", team);
      return updated;
    }).catch((error: unknown) =>
      mapConstraint(error, "team_name_unique", teamNameTaken()),
    );
  }

  deleteTeam(user: string, id: string, team: string) {
    return this.write(user, id, "manager", async (repo) => {
      present(await repo.team(id, team));
      await repo.deleteTeam(id, team);
      await repo.record(id, user, "team_deleted", team);
    }).catch((error: unknown) =>
      mapDependency(
        error,
        conflict("TEAM_IN_USE", "This team has a protected dependency."),
      ),
    );
  }

  addTeamMember(user: string, id: string, team: string, target: string) {
    return this.write(user, id, "manager", async (repo) => {
      present(await repo.team(id, team));
      const member = present(await repo.member(id, target));
      if (!(await repo.addTeamMember(id, team, target)))
        throw conflict(
          "TEAM_MEMBERSHIP_EXISTS",
          "This member already belongs to the team.",
        );
      await repo.record(id, user, "team_member_added", target);
      return member;
    });
  }

  removeTeamMember(user: string, id: string, team: string, target: string) {
    return this.write(user, id, "manager", async (repo) => {
      present(await repo.team(id, team));
      if (!(await repo.removeTeamMember(id, team, target))) throw missing();
      await repo.record(id, user, "team_member_removed", target);
    });
  }
}
