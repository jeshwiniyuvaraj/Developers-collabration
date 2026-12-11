import type { Pool, PoolClient } from "pg";
import { transaction } from "../../database/pool.ts";
import type { ProjectScope } from "../projects/projects.repository.ts";
import type {
  ProjectActor,
  ProjectsService,
} from "../projects/projects.service.ts";
import type { TaskContext } from "./tasks.dto.ts";
import { isError, present } from "./tasks.policy.ts";
import { unauthenticated } from "../../middleware/errors.ts";
import type { Item } from "./tasks.policy.ts";
import { TasksRepository } from "./tasks.repository.ts";

export type TaskActor = ProjectActor & {
  requestId: string;
  budget: (workspace: string) => void;
};
export type Target =
  { workspace_id: string; project_id: string } | { kind: Item; id: string };

export async function taskReadSnapshot<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
) {
  return transaction(pool, async (client) => {
    await client.query(
      "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
    );
    return work(client);
  });
}

type RequireAssignee = (user?: string | null) => Promise<void>;
type Work<T> = (
  repo: TasksRepository,
  context: TaskContext,
  project: string,
  requireAssignee: RequireAssignee,
) => Promise<T>;
export class TaskScope {
  private readonly pool: Pool;
  private readonly projects: Pick<
    ProjectsService,
    "checkVisibility" | "requireWriteEligibility" | "isCurrentAssignee"
  >;
  constructor(
    pool: Pool,
    projects: Pick<
      ProjectsService,
      "checkVisibility" | "requireWriteEligibility" | "isCurrentAssignee"
    >,
  ) {
    this.pool = pool;
    this.projects = projects;
  }

  run<T>(actor: TaskActor, target: Target, write: boolean, work: Work<T>) {
    const run = async (client: PoolClient) => {
      const repo = new TasksRepository(client);
      if (write)
        await client.query(
          "SET LOCAL lock_timeout = '1s'; SET LOCAL statement_timeout = '3s'",
        );
      const scope: ProjectScope =
        "kind" in target
          ? present(await repo.hint(target.kind, target.id), target.kind)
          : { workspace_id: target.workspace_id, id: target.project_id };
      const resolved = await (
        write
          ? this.projects.requireWriteEligibility(client, scope, actor)
          : this.projects.checkVisibility(client, scope, actor)
      ).catch(async (error: unknown) => {
        if (isError(error, "EMAIL_VERIFICATION_REQUIRED"))
          throw unauthenticated();
        if ("kind" in target) {
          if (isError(error, "PROJECT_RESOURCE_NOT_FOUND"))
            present(undefined, target.kind);
          if (isError(error, "PROJECT_ARCHIVED")) {
            const find =
              target.kind === "task"
                ? repo.task(scope.id, target.id)
                : repo.sprint(scope.id, target.id);
            present(await find, target.kind);
          }
        }
        throw error;
      });
      actor.budget(scope.workspace_id);
      const requireAssignee: RequireAssignee = async (user) => {
        if (
          user &&
          !(await this.projects.isCurrentAssignee(client, scope, user))
        )
          present(undefined, "assignee");
      };
      return work(
        repo,
        {
          workspace: scope.workspace_id,
          user: actor.principal.userId,
          manager: resolved.access.manager,
          active: resolved.project.archived_at === null,
        },
        scope.id,
        requireAssignee,
      );
    };
    return write
      ? transaction(this.pool, run)
      : taskReadSnapshot(this.pool, run);
  }
}
