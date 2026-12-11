import { randomUUID } from "node:crypto";
import { invalid } from "../../middleware/errors.ts";
import type { Audit } from "../../middleware/request.ts";
import { projectConflict } from "../projects/projects.policy.ts";
import type { WorkspaceCursors } from "../workspaces/workspaces.cursor.ts";
import { sprintDto } from "./tasks.dto.ts";
import {
  activeSprintExists,
  allocate,
  checkBatch,
  closedSprint,
  present,
  requireManager,
  versionConflict,
} from "./tasks.policy.ts";
import type { SprintCreate, SprintList, SprintPatch } from "./tasks.schema.ts";
import type { TaskActor, TaskScope } from "./tasks.scope.ts";
import { appendOrder, assignRanks, requiredRank } from "./tasks.service.ts";

export class SprintsService {
  private readonly scope: TaskScope;
  private readonly cursors: WorkspaceCursors;
  private readonly audit: Audit;

  constructor(scope: TaskScope, cursors: WorkspaceCursors, audit: Audit) {
    this.scope = scope;
    this.cursors = cursors;
    this.audit = audit;
  }
  list(actor: TaskActor, input: SprintList) {
    return this.scope.run(
      actor,
      input,
      false,
      async (repo, context, project) => {
        const page = await this.cursors.page(
          [
            "sprints",
            context.user,
            context.workspace,
            project,
            input.status ?? "",
          ],
          input,
          (after, limit) => repo.listSprints(input, after, limit),
        );
        return {
          ...page,
          items: page.items.map((row) => sprintDto(row, context)),
          actions: { create_sprint: context.active && context.manager },
        };
      },
    );
  }

  detail(actor: TaskActor, id: string) {
    return this.scope.run(
      actor,
      { kind: "sprint", id },
      false,
      async (repo, context, project) =>
        sprintDto(
          present(await repo.sprintProgress(project, id), "sprint"),
          context,
        ),
    );
  }

  create(actor: TaskActor, input: SprintCreate) {
    return this.scope.run(
      actor,
      input,
      true,
      async (repo, context, project) => {
        requireManager(context.manager);
        const id = randomUUID();
        await repo.insertSprint(project, id, context.user, input);
        return sprintDto(
          present(await repo.sprintProgress(project, id), "sprint"),
          context,
        );
      },
    );
  }

  patch(actor: TaskActor, id: string, input: SprintPatch) {
    return this.scope.run(
      actor,
      { kind: "sprint", id },
      true,
      async (repo, context, project) => {
        present(await repo.sprint(project, id), "sprint");
        requireManager(context.manager);
        const row = present(
          (await repo.lockSprints(project, [id])).get(id),
          "sprint",
        );
        if (row.status === "closed") throw closedSprint();
        if (row.version !== input.version) throw versionConflict("sprint");
        const name = input.name ?? row.name;
        const start_date = input.start_date ?? row.start_date;
        const end_date = input.end_date ?? row.end_date;
        const status = input.status ?? row.status;
        if (start_date > end_date)
          throw invalid("Enter an end date on or after the start date.");
        if (row.status !== status && (await repo.hasActive(project)))
          throw activeSprintExists();
        if (
          name !== row.name ||
          start_date !== row.start_date ||
          end_date !== row.end_date ||
          status !== row.status
        ) {
          const updated = await repo
            .updateSprint(row, { name, start_date, end_date, status })
            .catch((error: unknown) => {
              if (
                typeof error === "object" &&
                error !== null &&
                "code" in error &&
                error.code === "23505" &&
                "constraint" in error &&
                error.constraint === "sprints_one_active_idx"
              )
                throw activeSprintExists();
              throw error;
            });
          if (!updated) throw versionConflict("sprint");
        }
        return sprintDto(
          present(await repo.sprintProgress(project, id), "sprint"),
          context,
        );
      },
    );
  }

  async close(actor: TaskActor, id: string, version: number) {
    const result = await this.scope.run(
      actor,
      { kind: "sprint", id },
      true,
      async (repo, context, project) => {
        present(await repo.sprint(project, id), "sprint");
        requireManager(context.manager);
        const row = present(
          (await repo.lockSprints(project, [id])).get(id),
          "sprint",
        );
        if (row.status === "closed") {
          if (version !== row.version && version !== row.version - 1)
            throw versionConflict("sprint");
          return {
            data: sprintDto(
              present(await repo.sprintProgress(project, id), "sprint"),
              context,
            ),
            changed: false,
          };
        }
        if (row.version !== version) throw versionConflict("sprint");
        if (row.status !== "active")
          throw projectConflict(
            "SPRINT_STATUS_CONFLICT",
            "Activate this sprint before closing it.",
          );

        const tasks = await repo.closureTasks(project, id);
        const unfinished = tasks.filter((task) => task.status !== "done");
        const backlog = unfinished.length
          ? await appendOrder(repo, project, "backlog", unfinished.length)
          : [];
        const repack =
          unfinished.length > 0 &&
          allocate(backlog, backlog.length, unfinished.length).repack;
        const locked = repack ? [...tasks, ...backlog] : tasks;
        checkBatch(locked.length);
        await repo.lockTasks(
          project,
          locked.map((task) => task.id),
        );
        const time = await repo.operationTime(project, id);
        if (unfinished.length) {
          const positions = await assignRanks(
            repo,
            project,
            backlog,
            backlog.length,
            unfinished.length,
          );
          await repo.transferUnfinished(
            project,
            time,
            unfinished.map((task, index) => ({
              id: task.id,
              version: task.version,
              position: requiredRank(positions, index),
            })),
          );
          await repo.insertEvents(
            project,
            context.user,
            time,
            unfinished
              .filter((task) => task.status !== "backlog")
              .map((task) => ({
                id: task.id,
                from: task.status,
                to: "backlog",
                version: task.version + 1,
              })),
          );
          if (repack) await repo.checkRanks();
        }
        await repo.closeSprint(
          row,
          time,
          tasks.length - unfinished.length,
          tasks.length,
        );
        return {
          data: sprintDto(
            present(await repo.sprintProgress(project, id), "sprint"),
            context,
          ),
          changed: true,
        };
      },
    );
    if (result.changed)
      this.audit("sprint_closed", {
        workspace_id: result.data.workspace_id,
        project_id: result.data.project_id,
        sprint_id: id,
        actor_id: actor.principal.userId,
        request_id: actor.requestId,
        occurred_at: new Date().toISOString(),
      });
    return result.data;
  }
}
