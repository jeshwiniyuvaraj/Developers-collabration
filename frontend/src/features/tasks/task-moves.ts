import type { Placement, Status, Task } from "./tasks-api";

function between(items: Task[], index: number): Placement {
  const before = items[index - 1];
  const after = items[index];
  if (!before) return { kind: "first" };
  if (!after) return { kind: "last" };
  return { kind: "between", before_id: before.id, after_id: after.id };
}

export function dispositions(items: Task[], id: string): [string, Placement][] {
  const current = items.findIndex((task) => task.id === id);
  const rest = items.filter((task) => task.id !== id);
  const moves: [string, Placement][] = [];
  if (current > 0) moves.push(["Move up", between(rest, current - 1)]);
  if (current >= 0 && current < items.length - 1)
    moves.push(["Move down", between(rest, current + 1)]);
  return moves;
}

export function projectedCards(
  items: Task[],
  column: Status | "list",
  move: {
    id: string;
    status: Status;
    placement: Placement;
  },
  all: Task[],
) {
  const moving = all.find((task) => task.id === move.id);
  if (!moving) return items;
  const next = items.filter((task) => task.id !== move.id);
  if (column !== move.status) return next;
  let index = move.placement.kind === "first" ? 0 : next.length;
  if (move.placement.kind === "between") {
    const { after_id } = move.placement;
    index = next.findIndex((task) => task.id === after_id);
    if (index < 0) index = next.length;
  }
  next.splice(index, 0, { ...moving, status: move.status });
  return next;
}
