import { HttpError, unavailable } from "../../middleware/errors.ts";
import { projectConflict, projectDenied } from "../projects/projects.policy.ts";
import type { Placement, Status, TaskPatch } from "./tasks.schema.ts";

const transitions: Record<Status, readonly Status[]> = {
  backlog: ["todo"],
  todo: ["backlog", "in_progress", "done"],
  in_progress: ["todo", "done"],
  done: ["in_progress"],
};

export function checkTransition(from: Status, to: Status) {
  if (from !== to && !transitions[from].includes(to))
    throw projectConflict(
      "TASK_STATUS_CONFLICT",
      "Choose a status available from the current task status.",
    );
}

const missing = {
  task: ["TASK_NOT_FOUND", "This task is unavailable."],
  sprint: ["SPRINT_NOT_FOUND", "This sprint is unavailable."],
  assignee: ["ASSIGNEE_NOT_FOUND", "This assignee is unavailable."],
} as const;
export type Item = "task" | "sprint";
export function present<T>(
  value: T | undefined,
  kind: keyof typeof missing,
): T {
  if (value === undefined) {
    const [code, message] = missing[kind];
    throw new HttpError(404, code, message);
  }
  return value;
}
export function isError(error: unknown, code: string) {
  return error instanceof HttpError && error.code === code;
}
export function versionConflict(kind: Item) {
  return projectConflict(
    kind === "task" ? "TASK_VERSION_CONFLICT" : "SPRINT_VERSION_CONFLICT",
    `This ${kind} changed. Refresh and try again.`,
  );
}
export function orderConflict() {
  return projectConflict(
    "TASK_ORDER_CONFLICT",
    "The board order changed. Refresh and try again.",
  );
}
export function closedSprint() {
  return projectConflict("SPRINT_CLOSED", "This sprint is closed.");
}
export function activeSprintExists() {
  return projectConflict(
    "ACTIVE_SPRINT_EXISTS",
    "This project already has an active sprint.",
  );
}
export function requireManager(manager: boolean) {
  if (!manager) throw projectDenied();
}
export function authorizePatch(
  manager: boolean,
  own: boolean,
  input: TaskPatch,
) {
  if (
    !manager &&
    (!own ||
      "sprint_id" in input ||
      "assignee_id" in input ||
      "priority" in input ||
      "due_date" in input)
  )
    throw projectDenied();
}
export const batchLimit = 5000;
export function checkBatch(count: number) {
  if (count > batchLimit)
    throw unavailable("This operation exceeds the current transaction limit.");
}
export type Ranked = { id: string; position: string };
const max = 9007199254740991n;
const stride = 1024n;
export function allocate(
  order: readonly Ranked[],
  index: number,
  count: number,
) {
  const lower = BigInt(order[index - 1]?.position ?? 0);
  const upper = BigInt(order[index]?.position ?? max + 1n);
  if (index === order.length && lower + stride * BigInt(count) < upper)
    return {
      positions: Array.from(
        { length: count },
        (_, offset) => lower + stride * BigInt(offset + 1),
      ),
      repack: false,
    };
  const step = (upper - lower) / BigInt(count + 1);
  if (step > 0n)
    return {
      positions: Array.from(
        { length: count },
        (_, offset) => lower + step * BigInt(offset + 1),
      ),
      repack: false,
    };
  const total = order.length + count;
  checkBatch(total);
  const packedStride = (max + 1n) / BigInt(total + 1);
  if (packedStride < 1n) throw new Error("Rank space exhausted");
  return {
    positions: Array.from(
      { length: total },
      (_, offset) => packedStride * BigInt(offset + 1),
    ),
    repack: true,
  };
}

export function insertionIndex(
  order: readonly Ranked[],
  placement?: Placement,
) {
  if (placement?.kind === "first") return 0;
  if (placement?.kind !== "between") return order.length;
  const before = order.findIndex((row) => row.id === placement.before_id);
  if (before < 0 || order[before + 1]?.id !== placement.after_id)
    throw orderConflict();
  return before + 1;
}
