import type { Pool, PoolClient } from "pg";
import { transaction } from "../../database/pool.ts";
import { HttpError, unauthenticated } from "../../middleware/errors.ts";
import type { Audit } from "../../middleware/request.ts";
import { authTransaction } from "../auth/auth.repository.ts";
import type { Principal, Sessions } from "../auth/session.service.ts";
import type {
  Pagination,
  WorkspaceCursors,
} from "../workspaces/workspaces.cursor.ts";
import {
  mapDependency,
  missing as workspaceMissing,
} from "../workspaces/workspaces.policy.ts";
import { WorkspaceRepository } from "../workspaces/workspaces.repository.ts";
import { nameKey } from "../workspaces/workspaces.schema.ts";
import {
  canCreateProject,
  checkMilestoneStatus,
  checkProjectStatus,
  projectAccess,
  projectConflict,
  projectDenied,
  projectMissing,
  projectPresent,
  requireActive,
} from "./projects.policy.ts";
import { ProjectsRepository } from "./projects.repository.ts";
import type { Project, ProjectScope } from "./projects.repository.ts";
import type {
  MilestoneCreate,
  MilestoneUpdate,
  ProjectCreate,
  ProjectList,
  ProjectRole,
  ProjectUpdate,
} from "./projects.schema.ts";

type Progress =
  | { state: "unavailable" }
  | {
      state: "available";
      completed_task_count: number;
      total_eligible_task_count: number;
      percentage: number | null;
      as_of: string;
    };
type ProgressRead = (
  actor: Principal,
  scope: { workspace_id: string; project_id: string },
) => Promise<Progress>;
type DependentCleanup = (
  client: PoolClient,
  scope: ProjectScope,
  target: string,
  actor: string,
) => Promise<void | (() => void)>;
export type ProjectIntegrations = {
  progress?: ProgressRead;
  cleanup?: DependentCleanup;
};
type AccessChange = {
  workspace_id: string;
  project_id: string;
  kind: "assigned" | "role_changed" | "removed" | "archived";
  user_id?: string;
};
export type ProjectActor = {
  sessionId: string;
  principal: Principal;
};
type Actor = ProjectActor & {
  requestId: string;
  budget: (workspace: string) => void;
};
type Target = { id: string; kind: "project" | "milestone" };
type ScopedWork<T> = (
  repo: ProjectsRepository,
  project: Project,
  access: ReturnType<typeof projectAccess>,
  client: PoolClient,
) => Promise<T>;

const hidden = (id: string): Target => ({ id, kind: "project" });
const verificationRequired = () =>
  new HttpError(
    403,
    "EMAIL_VERIFICATION_REQUIRED",
    "Verify your email to continue.",
  );
const lastLead = () =>
  projectConflict(
    "LAST_PROJECT_LEAD",
    "Appoint a replacement project lead first.",
  );
const protectedMembership = () =>
  projectConflict(
    "PROJECT_MEMBERSHIP_DEPENDENCY",
    "This assignment has a protected dependency.",
  );

export class ProjectsService {
  private readonly listeners = new Set<
    (change: AccessChange) => void | Promise<void>
  >();
  private readonly pool: Pool;
  private readonly sessions: Sessions;
  private readonly cursors: WorkspaceCursors;
  private readonly audit: Audit;
  private readonly progress: ProgressRead | undefined;
  private readonly cleanup: DependentCleanup | undefined;

  constructor(
    pool: Pool,
    sessions: Sessions,
    cursors: WorkspaceCursors,
    audit: Audit,
    integrations: ProjectIntegrations = {},
  ) {
    this.pool = pool;
    this.sessions = sessions;
    this.cursors = cursors;
    this.audit = audit;
    this.progress = integrations.progress;
    this.cleanup = integrations.cleanup;
  }

  subscribe(listener: (change: AccessChange) => void | Promise<void>) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private publish(change: AccessChange) {
    for (const listener of this.listeners)
      void Promise.resolve()
        .then(() => listener(change))
        .catch(() =>
          this.audit("project_access_notification_failed", {
            project_id: change.project_id,
          }),
        );
  }

  private record(
    event: string,
    scope: ProjectScope,
    actor: Actor,
    target?: string,
  ) {
    this.audit(event, {
      workspace_id: scope.workspace_id,
      project_id: scope.id,
      actor_id: actor.principal.userId,
      request_id: actor.requestId,
      occurred_at: new Date().toISOString(),
      ...(target ? { user_id: target } : {}),
    });
  }

  private async verify(client: PoolClient, actor: ProjectActor) {
    const fresh = (
      await this.sessions.find(actor.sessionId, authTransaction(client))
    )?.principal;
    if (!fresh || fresh.userId !== actor.principal.userId)
      throw unauthenticated();
    if (!fresh.verified) throw verificationRequired();
  }

  private read<T>(work: (client: PoolClient) => Promise<T>) {
    return transaction(this.pool, async (client) => {
      await client.query(
        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
      );
      return work(client);
    });
  }

  private async resolve(
    client: PoolClient,
    scope: ProjectScope,
    actor: ProjectActor,
    write: boolean,
  ) {
    const user = actor.principal.userId;
    const repo = new ProjectsRepository(client);
    const workspace = new WorkspaceRepository(client);
    if (write) {
      const preliminary = await workspace.details(scope.workspace_id, user);
      if (
        !preliminary ||
        !projectAccess(
          preliminary.role,
          (await repo.member(scope, user))?.role ?? null,
        ).visible
      )
        throw projectMissing();
      if (!(await workspace.lock(scope.workspace_id))) throw projectMissing();
    }
    const locked = write
      ? projectPresent(await repo.project(scope, true))
      : undefined;
    await this.verify(client, actor);
    const membership = await workspace.details(scope.workspace_id, user);
    if (!membership) throw projectMissing();
    const access = projectAccess(
      membership.role,
      (await repo.member(scope, user))?.role ?? null,
    );
    if (!access.visible) throw projectMissing();
    const project = locked ?? projectPresent(await repo.project(scope));
    return { project, access };
  }

  // Downstream owners add their own action-level authorization after resolving project scope.
  checkVisibility(
    client: PoolClient,
    scope: ProjectScope,
    actor: ProjectActor,
  ) {
    return this.resolve(client, scope, actor, false);
  }

  async requireWriteEligibility(
    client: PoolClient,
    scope: ProjectScope,
    actor: ProjectActor,
  ) {
    const result = await this.resolve(client, scope, actor, true);
    requireActive(result.project.archived_at);
    return result;
  }

  async isCurrentAssignee(
    client: PoolClient,
    scope: ProjectScope,
    userId: string,
  ) {
    return (
      (await new ProjectsRepository(client).member(scope, userId)) !== undefined
    );
  }

  private scoped<T>(
    actor: Actor,
    target: Target,
    mode: "read" | "manage" | "archive" | "owner",
    work: ScopedWork<T>,
  ) {
    const run = async (client: PoolClient) => {
      const repo = new ProjectsRepository(client);
      const scope = projectPresent(await repo.hint(target.id, target.kind));
      const { project, access } = await this.resolve(
        client,
        scope,
        actor,
        mode !== "read",
      );
      actor.budget(scope.workspace_id);
      if (
        mode !== "read" &&
        !(mode === "owner" ? access.owner : access.manager)
      )
        throw projectDenied();
      return work(repo, project, access, client);
    };
    return mode === "read" ? this.read(run) : transaction(this.pool, run);
  }

  async list(actor: Actor, input: ProjectList) {
    return this.read(async (client) => {
      await this.verify(client, actor);
      const user = actor.principal.userId;
      if (
        !(await new WorkspaceRepository(client).details(
          input.workspace_id,
          user,
        ))
      )
        throw workspaceMissing();
      actor.budget(input.workspace_id);
      const q = nameKey(input.q ?? "");
      const repo = new ProjectsRepository(client);
      return this.cursors.page(
        [
          "projects",
          user,
          input.workspace_id,
          q,
          input.archive_state,
          input.status ?? "",
          input.deadline_from ?? "",
          input.deadline_to ?? "",
        ],
        input,
        (after, limit) => repo.list(input, user, q, after, limit),
      );
    });
  }

  async create(actor: Actor, input: ProjectCreate) {
    const project = await transaction(this.pool, async (client) => {
      const workspace = new WorkspaceRepository(client);
      const repo = new ProjectsRepository(client);
      const user = actor.principal.userId;
      if (
        !(await workspace.details(input.workspace_id, user)) ||
        !(await workspace.lock(input.workspace_id))
      )
        throw workspaceMissing();
      await this.verify(client, actor);
      const current = await workspace.details(input.workspace_id, user);
      if (!current) throw workspaceMissing();
      actor.budget(input.workspace_id);
      if (!canCreateProject(current.role)) throw projectDenied();
      const scope = await repo.insert(input);
      await repo.addMember(scope, user, "lead");
      return projectPresent(await repo.project(scope));
    });
    this.record("project_created", project, actor);
    return project;
  }

  async detail(actor: Actor, id: string) {
    const data = await this.scoped(
      actor,
      hidden(id),
      "read",
      async (_repo, project, access) => {
        const active = project.archive_state === "active";
        return {
          ...project,
          actions: {
            edit: active && access.manager,
            archive: active && access.manager,
            manage_milestones: active && access.manager,
            manage_members: active && access.manager,
            manage_leads: active && access.owner,
          },
        };
      },
    );
    let progress: Progress = { state: "unavailable" };
    if (this.progress) {
      try {
        progress = await this.progress(actor.principal, {
          project_id: data.id,
          workspace_id: data.workspace_id,
        });
      } catch (error) {
        if (!(error instanceof HttpError && error.status === 503)) throw error;
      }
    }
    return { ...data, progress };
  }

  update(actor: Actor, id: string, fields: ProjectUpdate) {
    return this.scoped(actor, hidden(id), "manage", async (repo, current) => {
      requireActive(current.archived_at);
      checkProjectStatus(current.status, fields.status);
      await repo.update(current, fields);
      return projectPresent(await repo.project(current));
    });
  }

  async archive(actor: Actor, id: string) {
    const result = await this.scoped(
      actor,
      hidden(id),
      "archive",
      async (repo, project) => {
        if (project.archived_at) return { project, changed: false };
        await repo.archive(project);
        return {
          project: projectPresent(await repo.project(project)),
          changed: true,
        };
      },
    );
    if (result.changed) {
      this.record("project_archived", result.project, actor);
      this.publish({
        workspace_id: result.project.workspace_id,
        project_id: id,
        kind: "archived",
      });
    } else this.record("project_archive_replayed", result.project, actor);
    return result.project;
  }

  members(actor: Actor, id: string, paging: Pagination) {
    return this.scoped(actor, hidden(id), "read", (repo, project) =>
      this.cursors.page(
        ["project-members", actor.principal.userId, project.workspace_id, id],
        paging,
        (after, limit) => repo.members(project, after, limit),
      ),
    );
  }

  async assign(actor: Actor, id: string, target: string, role: ProjectRole) {
    const result = await this.scoped(
      actor,
      hidden(id),
      "manage",
      async (repo, project, access, client) => {
        if (
          !(await new WorkspaceRepository(client).isVerifiedMember(
            project.workspace_id,
            target,
          ))
        )
          throw projectMissing();
        if (
          role === "lead" &&
          (!access.owner || target === actor.principal.userId)
        )
          throw projectDenied();
        requireActive(project.archived_at);
        if (!(await repo.addMember(project, target, role)))
          throw projectConflict(
            "PROJECT_MEMBERSHIP_EXISTS",
            "This workspace member is already assigned.",
          );
        return {
          project,
          member: projectPresent(await repo.member(project, target)),
        };
      },
    );
    this.record("project_member_assigned", result.project, actor, target);
    this.publish({
      workspace_id: result.project.workspace_id,
      project_id: id,
      user_id: target,
      kind: "assigned",
    });
    return result.member;
  }

  async changeRole(
    actor: Actor,
    id: string,
    target: string,
    role: ProjectRole,
  ) {
    const result = await this.scoped(
      actor,
      hidden(id),
      "owner",
      async (repo, project) => {
        if (target === actor.principal.userId) throw projectDenied();
        const member = projectPresent(await repo.member(project, target));
        requireActive(project.archived_at);
        if (member.role === role) return { project, member, changed: false };
        if (
          member.role === "lead" &&
          !(await repo.hasOtherLead(project, target))
        )
          throw lastLead();
        await repo.changeRole(project, target, role);
        return {
          project,
          member: projectPresent(await repo.member(project, target)),
          changed: true,
        };
      },
    );
    if (result.changed) {
      this.record("project_role_changed", result.project, actor, target);
      this.publish({
        workspace_id: result.project.workspace_id,
        project_id: id,
        user_id: target,
        kind: "role_changed",
      });
    }
    return result.member;
  }

  async remove(actor: Actor, id: string, target: string) {
    const { project, notify } = await this.scoped(
      actor,
      hidden(id),
      "manage",
      async (repo, current, access, client) => {
        if (target === actor.principal.userId) throw projectDenied();
        const member = projectPresent(await repo.member(current, target));
        if (member.role === "lead" && !access.owner) throw projectDenied();
        requireActive(current.archived_at);
        if (
          member.role === "lead" &&
          !(await repo.hasOtherLead(current, target))
        )
          throw lastLead();
        const notify = await this.removeGrant(
          client,
          repo,
          current,
          target,
          actor.principal.userId,
        ).catch((error: unknown) =>
          mapDependency(error, protectedMembership()),
        );
        return { project: current, notify };
      },
    );
    notify?.();
    this.record("project_member_removed", project, actor, target);
    this.publish({
      workspace_id: project.workspace_id,
      project_id: id,
      user_id: target,
      kind: "removed",
    });
  }

  private async removeGrant(
    client: PoolClient,
    repo: ProjectsRepository,
    scope: ProjectScope,
    target: string,
    actor: string,
  ) {
    const notify = await this.cleanup?.(
      client,
      { workspace_id: scope.workspace_id, id: scope.id },
      target,
      actor,
    );
    await repo.removeMember(scope, target);
    return notify;
  }

  async beforeWorkspaceExit(
    client: PoolClient,
    workspace: string,
    target: string,
    actor: string,
  ) {
    const repo = new ProjectsRepository(client);
    const projects = await repo.lockExitProjects(workspace, target);
    const notifications: (() => void)[] = [];
    for (const project of projects) {
      if (
        !project.archived_at &&
        project.role === "lead" &&
        !(await repo.hasOtherLead(project, target))
      )
        throw projectConflict(
          "MEMBERSHIP_DEPENDENCY",
          "Appoint a replacement lead before removing this workspace membership.",
        );
      const notify = await this.removeGrant(
        client,
        repo,
        project,
        target,
        actor,
      );
      if (notify) notifications.push(notify);
    }
    if (!projects.length) return undefined;
    return () => {
      for (const notify of notifications) notify();
      for (const project of projects) {
        this.audit("project_membership_exit_cleanup", {
          workspace_id: workspace,
          project_id: project.id,
          user_id: target,
          actor_id: actor,
          occurred_at: new Date().toISOString(),
        });
        this.publish({
          workspace_id: workspace,
          project_id: project.id,
          user_id: target,
          kind: "removed",
        });
      }
    };
  }

  milestones(actor: Actor, id: string, paging: Pagination) {
    return this.scoped(actor, hidden(id), "read", (repo, project) =>
      this.cursors.page(
        [
          "project-milestones",
          actor.principal.userId,
          project.workspace_id,
          id,
        ],
        paging,
        (after, limit) => repo.milestones(project, after, limit),
      ),
    );
  }

  createMilestone(actor: Actor, id: string, fields: MilestoneCreate) {
    return this.scoped(actor, hidden(id), "manage", async (repo, project) => {
      requireActive(project.archived_at);
      const milestone = await repo.insertMilestone(project, fields);
      return projectPresent(await repo.milestone(project, milestone));
    });
  }

  milestone(actor: Actor, id: string) {
    return this.scoped(
      actor,
      { id, kind: "milestone" },
      "read",
      async (repo, project) =>
        projectPresent(await repo.milestone(project, id)),
    );
  }

  updateMilestone(actor: Actor, id: string, fields: MilestoneUpdate) {
    return this.scoped(
      actor,
      { id, kind: "milestone" },
      "manage",
      async (repo, project) => {
        const current = projectPresent(await repo.milestone(project, id));
        requireActive(project.archived_at);
        checkMilestoneStatus(current.status, fields.status);
        await repo.updateMilestone(project, current, fields);
        return projectPresent(await repo.milestone(project, id));
      },
    );
  }
}
