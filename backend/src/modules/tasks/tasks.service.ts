import { randomUUID } from "node:crypto";
import { invalid } from "../../middleware/errors.ts";
import type { Audit } from "../../middleware/request.ts";
import type {
  WorkspaceCursors,
  Pagination,
} from "../workspaces/workspaces.cursor.ts";
import { taskDto } from "./tasks.dto.ts";
import {
  allocate,
  authorizePatch,
  checkTransition,
  closedSprint,
  insertionIndex,
  present,
  requireManager,
  versionConflict,
} from "./tasks.policy.ts";
import type { Ranked } from "./tasks.policy.ts";
import type { TaskFields, TasksRepository } from "./tasks.repository.ts";
import type { TaskActor, TaskScope } from "./tasks.scope.ts";
import type {
  Status,
  TaskCreate,
  TaskList,
  TaskPatch,
} from "./tasks.schema.ts";

export async function appendOrder(
  repo: TasksRepository,
  project: string,
  status: Status,
  count: number,
) {
  const tail = await repo.column(project, null, status, true);
  return allocate(tail, tail.length, count).repack
    ? repo.column(project, null, status)
    : tail;
}

export async function assignRanks(
  repo: TasksRepository,
  project: string,
  order: Ranked[],
  index: number,
  count: number,
) {
  const allocation = allocate(order, index, count);
  if (!allocation.repack) return allocation.positions;
  await repo.ranks(
    project,
    order.map((row, i) => ({
      id: row.id,
      position: requiredRank(allocation.positions, i < index ? i : i + count),
    })),
  );
  return allocation.positions.slice(index, index + count);
}
export function requiredRank(positions: bigint[], index: number) {
  const position = positions[index];
  if (position === undefined) throw new Error("Missing task rank");
  return position;
}

export class TasksService {
  private readonly scope: TaskScope;
  private readonly cursors: WorkspaceCursors;
  private readonly audit: Audit;
  constructor(scope: TaskScope, cursors: WorkspaceCursors, audit: Audit) {
    this.scope = scope;
    this.cursors = cursors;
    this.audit = audit;
  }

  list(actor: TaskActor, input: TaskList) {
    return this.scope.run(
      actor,
      input,
      false,
      async (repo, context, project, requireAssignee) => {
        const {
          sprint_id,
          assignee_id,
          view,
          status,
          priority,
          due_from,
          due_to,
          q,
        } = input;
        if (sprint_id && sprint_id !== "backlog")
          present(await repo.sprint(project, sprint_id), "sprint");
        if (assignee_id !== "unassigned") await requireAssignee(assignee_id);
        const page = await this.cursors.page(
          [
            "tasks",
            context.user,
            context.workspace,
            project,
            JSON.stringify([
              view,
              sprint_id,
              status,
              priority,
              assignee_id,
              due_from,
              due_to,
              q,
            ]),
          ],
          input,
          (after, limit) => repo.listTasks(input, after, limit),
          view === "board",
        );
        return {
          ...page,
          items: page.items.map((task) => taskDto(task, context)),
          actions: { create_task: context.active && context.manager },
        };
      },
    );
  }

  detail(actor: TaskActor, id: string) {
    return this.scope.run(
      actor,
      { kind: "task", id },
      false,
      async (repo, context, project) =>
        taskDto(present(await repo.task(project, id), "task"), context),
    );
  }

  events(actor: TaskActor, id: string, input: Pagination) {
    return this.scope.run(
      actor,
      { kind: "task", id },
      false,
      async (repo, context, project) => {
        present(await repo.task(project, id), "task");
        return this.cursors.page(
          ["task-events", context.user, context.workspace, project, id],
          input,
          (after, limit) => repo.events(project, id, after, limit),
        );
      },
    );
  }

  create(actor: TaskActor, input: TaskCreate) {
    return this.scope.run(
      actor,
      input,
      true,
      async (repo, context, project, requireAssignee) => {
        requireManager(context.manager);
        await requireAssignee(input.assignee_id);
        const data = {
          title: input.title,
          description: input.description ?? null,
          assignee_id: input.assignee_id ?? null,
          due_date: input.due_date ?? null,
          priority: input.priority ?? "medium",
          status: input.status,
          sprint_id: null,
        };
        const order = await appendOrder(repo, project, data.status, 1);
        const id = randomUUID();
        const repack = allocate(order, order.length, 1).repack;
        if (repack)
          await repo.lockTasks(
            project,
            order.map((task) => task.id),
          );
        const rank = requiredRank(
          await assignRanks(repo, project, order, order.length, 1),
          0,
        );
        const task = await repo.insertTask(
          project,
          id,
          context.user,
          data,
          rank,
        );
        if (repack) await repo.checkRanks();
        return taskDto(task, context);
      },
    );
  }

  patch(actor: TaskActor, id: string, input: TaskPatch) {
    const anchors =
      input.placement?.kind === "between"
        ? [input.placement.before_id, input.placement.after_id]
        : [];
    if (anchors.includes(id))
      throw invalid("Choose different placement anchors.");
    return this.scope.run(
      actor,
      { kind: "task", id },
      true,
      async (repo, context, project, requireAssignee) => {
        const row = present(await repo.task(project, id), "task");
        authorizePatch(
          context.manager,
          row.assignee_id === context.user,
          input,
        );
        const { version, placement, ...changes } = input;
        const data: TaskFields = {
          title: row.title,
          description: row.description,
          assignee_id: row.assignee_id,
          priority: row.priority,
          due_date: row.due_date,
          status: row.status,
          sprint_id: row.sprint_id,
          ...changes,
        };
        const sprints = await repo.lockSprints(project, [
          row.sprint_id,
          data.sprint_id,
        ]);
        for (const sprint of [row.sprint_id, data.sprint_id]) {
          if (
            sprint &&
            present(sprints.get(sprint), "sprint").status === "closed"
          )
            throw closedSprint();
        }
        if (row.version !== version) throw versionConflict("task");
        checkTransition(row.status, data.status);
        await requireAssignee(changes.assignee_id);
        for (const anchor of anchors)
          present(await repo.task(project, anchor), "task");

        const newColumn =
          data.sprint_id !== row.sprint_id || data.status !== row.status;
        const order =
          newColumn || placement
            ? await repo.column(project, data.sprint_id, data.status)
            : [];
        const originalIndex = order.findIndex((entry) => entry.id === id);
        const destination = order.filter((entry) => entry.id !== id);
        const index =
          newColumn || placement
            ? insertionIndex(destination, placement)
            : originalIndex;
        const moved = newColumn || index !== originalIndex;
        const changed =
          data.title !== row.title ||
          data.description !== row.description ||
          data.assignee_id !== row.assignee_id ||
          data.priority !== row.priority ||
          data.due_date !== row.due_date;
        const repack = moved && allocate(destination, index, 1).repack;
        await repo.lockTasks(
          project,
          repack ? [id, ...destination.map((entry) => entry.id)] : [id],
        );
        if (!moved && !changed) return taskDto(row, context);

        const position = moved
          ? requiredRank(
              await assignRanks(repo, project, destination, index, 1),
              0,
            )
          : BigInt(row.position);
        const updated = await repo.updateTask(
          project,
          id,
          version,
          data,
          position,
          data.sprint_id
            ? present(sprints.get(data.sprint_id), "sprint").status
            : null,
        );
        if (!updated) throw versionConflict("task");
        if (row.status !== data.status)
          await repo.insertEvents(project, context.user, updated.event_time, [
            { id, from: row.status, to: data.status, version: updated.version },
          ]);
        if (repack) await repo.checkRanks();
        return taskDto(updated, context);
      },
    );
  }

  async delete(actor: TaskActor, id: string, version: number) {
    const workspace = await this.scope.run(
      actor,
      { kind: "task", id },
      true,
      async (repo, context, project) => {
        const row = present(await repo.task(project, id), "task");
        requireManager(context.manager);
        const sprints = await repo.lockSprints(project, [row.sprint_id]);
        if (
          row.sprint_id &&
          present(sprints.get(row.sprint_id), "sprint").status === "closed"
        )
          throw closedSprint();
        await repo.lockTasks(project, [id]);
        if (
          row.version !== version ||
          !(await repo.deleteTask(project, id, version))
        )
          throw versionConflict("task");
        return { workspace_id: context.workspace, project_id: project };
      },
    );
    this.audit("task_deleted", {
      ...workspace,
      task_id: id,
      actor_id: actor.principal.userId,
      request_id: actor.requestId,
      occurred_at: new Date().toISOString(),
    });
  }
}
