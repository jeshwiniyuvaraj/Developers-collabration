import type { Pool, PoolClient } from "pg";
import { transaction } from "../../database/pool.ts";
import { HttpError, unauthenticated } from "../../middleware/errors.ts";
import { sessionKey } from "../auth/auth.crypto.ts";
import { authTransaction } from "../auth/auth.repository.ts";
import type { Sessions } from "../auth/session.service.ts";
import type {
  ProjectActor,
  ProjectsService,
} from "../projects/projects.service.ts";
import { WorkspaceRepository } from "../workspaces/workspaces.repository.ts";
import type { Scope } from "./repositories.store.ts";

export type RepositoryActor = ProjectActor & {
  budget: (workspace: string) => void;
};
export const missingRepository = () =>
  new HttpError(
    404,
    "REPOSITORY_RESOURCE_NOT_FOUND",
    "This repository resource is unavailable.",
  );
export const denied = () =>
  new HttpError(
    403,
    "PROJECT_ACTION_DENIED",
    "You cannot perform this repository action.",
  );

export class RepositoryScope {
  private readonly pool: Pool;
  private readonly projects: ProjectsService;
  private readonly sessions: Sessions;
  constructor(pool: Pool, projects: ProjectsService, sessions: Sessions) {
    this.pool = pool;
    this.projects = projects;
    this.sessions = sessions;
  }
  async project(
    client: PoolClient,
    scope: Scope,
    actor: RepositoryActor,
    mode: "read" | "discover" | "write",
  ) {
    const target = { workspace_id: scope.workspace_id, id: scope.project_id };
    const authorize =
      mode === "write"
        ? this.projects.requireWriteEligibility(client, target, actor)
        : this.projects.checkVisibility(client, target, actor);
    const result = await authorize.catch((error: unknown) => {
      if (
        error instanceof HttpError &&
        error.code === "PROJECT_RESOURCE_NOT_FOUND"
      )
        throw missingRepository();
      if (
        error instanceof HttpError &&
        error.code === "EMAIL_VERIFICATION_REQUIRED"
      )
        throw unauthenticated();
      throw error;
    });
    if (mode !== "read" && !result.access.manager) throw denied();
    if (mode === "discover" && result.project.archived_at)
      throw new HttpError(
        409,
        "PROJECT_ARCHIVED",
        "This project has been archived.",
      );
    return result;
  }
  async connection(
    client: PoolClient,
    workspaceId: string,
    projectId: string | null,
    actor: RepositoryActor,
  ) {
    const workspace = new WorkspaceRepository(client);
    const member = await workspace.details(workspaceId, actor.principal.userId);
    if (!member || !(await workspace.lock(workspaceId)))
      throw missingRepository();
    // Serialize state consumption and binding with session revocation.
    await client.query(
      "SELECT sid FROM codesync.sessions WHERE sid=$1 FOR UPDATE",
      [sessionKey(actor.sessionId)],
    );
    const session = await this.sessions.find(
      actor.sessionId,
      authTransaction(client),
    );
    if (
      !session?.principal?.verified ||
      session.principal.userId !== actor.principal.userId
    )
      throw unauthenticated();
    const current = await workspace.details(
      workspaceId,
      actor.principal.userId,
    );
    if (!current) throw missingRepository();
    if (!["owner", "admin"].includes(current.role)) throw denied();
    if (projectId)
      await this.project(
        client,
        { workspace_id: workspaceId, project_id: projectId },
        actor,
        "write",
      );
    return session.expires;
  }
  transaction<T>(work: (client: PoolClient) => Promise<T>) {
    return transaction(this.pool, async (client) => {
      await client.query(
        "SET LOCAL lock_timeout = '1s'; SET LOCAL statement_timeout = '3s'",
      );
      return work(client);
    });
  }
}
