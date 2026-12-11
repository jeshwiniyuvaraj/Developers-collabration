import { useCallback, useEffect, useRef, useState } from "react";
import type { DragEvent, FormEvent } from "react";
import { Link } from "react-router-dom";
import { Notice, value } from "../../components/common/form";
import { useResource } from "../../components/common/use-resource";
import { ApiError, errorMessage, isAbort } from "../../services/api";
import { ReadError } from "../projects/project-list-page";
import { SelectField } from "../workspaces/workspace-controls";
import { dispositions, projectedCards } from "./task-moves";
import { destinations, TaskForm } from "./task-fields";
import {
  priorityLabel,
  statusLabel,
  taskPath,
  taskStatus,
  tasksApi,
} from "./tasks-api";
import type {
  Placement,
  Scope,
  Status,
  Task,
  TaskPage,
  TaskPatch,
} from "./tasks-api";

type Column = Status | "list";
type Page = TaskPage & { serverDay?: string };
type Columns = Partial<Record<Column, Page>>;
type Move = { id: string; status: Status; placement: Placement };

function MoveControls({
  task,
  column,
  relative,
  disabled,
  move,
}: {
  task: Task;
  column: Task[];
  relative: boolean;
  disabled: boolean;
  move: (intent: Move) => void;
}) {
  if (!task.actions.move_status && !task.actions.reorder) return null;
  const adjacent = relative ? dispositions(column, task.id) : [];
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const status = taskStatus.safeParse(value(form, "destination"));
    const kind = value(form, "position") === "first" ? "first" : "last";
    if (status.success)
      move({ id: task.id, status: status.data, placement: { kind } });
  }
  return (
    <details className="task-move">
      <summary>Move {task.title}</summary>
      <form onSubmit={submit} className="workspace-flow">
        <SelectField
          label="Destination status"
          name="destination"
          defaultValue={task.status}
          disabled={disabled}
        >
          {(task.actions.move_status
            ? destinations(task.status)
            : [task.status]
          ).map((status) => (
            <option value={status} key={status}>
              {statusLabel[status]}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Placement in the full column"
          name="position"
          defaultValue="last"
          disabled={disabled}
        >
          <option value="first">First</option>
          <option value="last">Last</option>
        </SelectField>
        <button type="submit" className="secondary" disabled={disabled}>
          Move task
        </button>
      </form>
      {task.actions.reorder &&
        adjacent.map(([label, placement]) => (
          <button
            type="button"
            className="secondary"
            disabled={disabled}
            key={label}
            onClick={() =>
              move({ id: task.id, status: task.status, placement })
            }
          >
            {label}
          </button>
        ))}
    </details>
  );
}

export function TaskBoard({
  scope,
  view,
  sprint,
  filters,
  canWrite,
  changed,
}: {
  scope: Scope;
  view: "board" | "list";
  sprint: string;
  filters: Record<string, string>;
  canWrite: boolean;
  changed: () => void;
}) {
  const keys: readonly Column[] =
    view === "list"
      ? ["list"]
      : taskStatus.options.filter(
          (status) => !filters.status || filters.status === status,
        );
  const load = useCallback(
    (column: Column, cursor: string | undefined, signal: AbortSignal) =>
      tasksApi.list(
        scope,
        {
          ...filters,
          view,
          ...(sprint ? { sprint_id: sprint } : {}),
          ...(column === "list" ? {} : { status: column }),
        },
        cursor,
        signal,
      ),
    [scope, filters, sprint, view],
  );
  const initial = useCallback(
    async (signal: AbortSignal) => {
      const columns: readonly Column[] =
        view === "list"
          ? ["list"]
          : taskStatus.options.filter(
              (status) => !filters.status || filters.status === status,
            );
      return Object.fromEntries(
        await Promise.all(
          columns.map(async (key) => [key, await load(key, undefined, signal)]),
        ),
      ) as Columns;
    },
    [view, filters.status, load],
  );
  const { resource, retry } = useResource(initial);
  const [extra, setExtra] = useState<Columns>({});
  const [pending, setPending] = useState<Move>();
  const [loadingColumn, setLoadingColumn] = useState<Column>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [rejected, setRejected] = useState<Move>();
  const [creating, setCreating] = useState(false);
  const [focus, setFocus] = useState<{ id: string; status: Status }>();
  const operation = useRef<AbortController | null>(null);
  const dragging = useRef<string | null>(null);
  const board = useRef<HTMLDivElement>(null);
  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => {
    if (resource.state !== "ready" || !focus) return;
    const target =
      board.current?.querySelector<HTMLElement>(
        `[data-task-link="${focus.id}"]`,
      ) ??
      board.current?.querySelector<HTMLElement>(
        `[data-column-heading="${focus.status}"]`,
      ) ??
      board.current;
    target?.focus();
  }, [resource, focus]);

  const columns =
    resource.state === "ready" ? { ...resource.data, ...extra } : {};
  const cards = Object.values(columns).flatMap((page) => page?.items ?? []);
  const noContentFilters = !Object.keys(filters).some(
    (key) => key !== "status",
  );
  const isComplete = (status: Status) =>
    noContentFilters && !!columns[status] && !columns[status]?.next_cursor;
  const canMove = (task: Task, intent: Move) =>
    canWrite &&
    (intent.status === task.status
      ? task.actions.reorder
      : task.actions.move_status) &&
    destinations(task.status).includes(intent.status);
  const placementValid = (intent: Move) => {
    if (intent.placement.kind !== "between") return true;
    const items =
      columns[intent.status]?.items.filter((task) => task.id !== intent.id) ??
      [];
    const { before_id, after_id } = intent.placement;
    const before = items.findIndex((task) => task.id === before_id);
    return (
      isComplete(intent.status) &&
      before >= 0 &&
      items[before + 1]?.id === after_id
    );
  };
  const refresh = () => {
    setExtra({});
    retry();
    changed();
  };
  async function more(column: Column) {
    const page = columns[column];
    if (operation.current || !page?.next_cursor) return;
    const current = new AbortController();
    operation.current = current;
    setLoadingColumn(column);
    try {
      const result = await load(column, page.next_cursor, current.signal);
      const merged = new Map(page.items.map((task) => [task.id, task]));
      for (const task of result.items) merged.set(task.id, task);
      if (!current.signal.aborted)
        setExtra((prior) => ({
          ...prior,
          [column]: { ...result, items: [...merged.values()] },
        }));
    } catch (cause) {
      if (!isAbort(cause)) {
        setError(errorMessage(cause));
        refresh();
      }
    } finally {
      operation.current = null;
      if (!current.signal.aborted) setLoadingColumn(undefined);
    }
  }

  async function move(intent: Move) {
    const task = cards.find((item) => item.id === intent.id);
    if (
      operation.current ||
      !task ||
      !canMove(task, intent) ||
      !placementValid(intent)
    )
      return;
    const current = new AbortController();
    operation.current = current;
    setPending(intent);
    setError("");
    setRejected(undefined);
    setMessage(`Moving ${task.title}…`);
    const patch: TaskPatch = { placement: intent.placement };
    if (intent.status !== task.status) patch.status = intent.status;
    try {
      const updated = await tasksApi.patch(task, patch, current.signal);
      if (!current.signal.aborted) {
        setMessage(`${updated.title} moved to ${statusLabel[updated.status]}.`);
        setFocus({ id: updated.id, status: updated.status });
        refresh();
      }
    } catch (cause) {
      if (!isAbort(cause)) {
        setMessage("");
        setError(errorMessage(cause));
        if (!(
          cause instanceof ApiError &&
          [
            "TASK_NOT_FOUND",
            "PROJECT_ACTION_DENIED",
            "SPRINT_CLOSED",
            "PROJECT_ARCHIVED",
          ].includes(cause.code)
        ))
          setRejected(intent);
        refresh();
      }
    } finally {
      operation.current = null;
      if (!current.signal.aborted) setPending(undefined);
    }
  }

  function drop(event: DragEvent, status: Status, placement: Placement) {
    if (!dragging.current) return;
    event.preventDefault();
    event.stopPropagation();
    void move({ id: dragging.current, status, placement });
    dragging.current = null;
  }
  function dropBefore(
    event: DragEvent,
    status: Status,
    items: Task[],
    after: Task,
  ) {
    if (!isComplete(status)) return;
    const order = items.filter((task) => task.id !== dragging.current);
    const target = order.findIndex((task) => task.id === after.id);
    if (target < 0) return;
    const predecessor = order[target - 1];
    drop(
      event,
      status,
      predecessor
        ? { kind: "between", before_id: predecessor.id, after_id: after.id }
        : { kind: "first" },
    );
  }

  const rejectedTask =
    rejected && cards.find((task) => task.id === rejected.id);
  return (
    <div className="workspace-flow">
      <header className="heading-row">
        <h2>{view === "board" ? "Kanban board" : "Task list"}</h2>
        {canWrite &&
          Object.values(columns).some((page) => page?.actions.create_task) &&
          !creating && (
            <button type="button" onClick={() => setCreating(true)}>
              New task
            </button>
          )}
      </header>
      {canWrite && creating && (
        <TaskForm
          project={scope.project_id}
          onCancel={() => setCreating(false)}
          onSave={async (draft, signal) => {
            if (draft.status !== "backlog" && draft.status !== "todo") return;
            try {
              const result = await tasksApi.create(
                scope,
                { ...draft, status: draft.status },
                signal,
              );
              if (!signal.aborted) {
                setMessage(
                  `${result.title} created in the unscheduled backlog.`,
                );
                setCreating(false);
                refresh();
              }
            } catch (cause) {
              if (!signal.aborted) {
                setMessage(
                  "Task list refreshed. Check the unscheduled backlog before submitting again.",
                );
                refresh();
              }
              throw cause;
            }
          }}
        />
      )}
      <p role="status" aria-live="polite">
        {message}
      </p>
      {error && <Notice error>{error}</Notice>}
      {rejected &&
        rejectedTask &&
        canMove(rejectedTask, rejected) &&
        placementValid(rejected) && (
          <button
            type="button"
            className="secondary"
            onClick={() => void move(rejected)}
          >
            Retry move with current task version
          </button>
        )}
      {rejected &&
        resource.state === "ready" &&
        rejected.placement.kind === "between" &&
        !placementValid(rejected) && (
          <p>The move destination changed. Choose a new placement.</p>
        )}
      {resource.state === "loading" && <p role="status">Loading tasks…</p>}
      {resource.state === "error" && (
        <ReadError message={resource.error} retry={refresh} />
      )}
      <div
        ref={board}
        tabIndex={-1}
        className={view === "board" ? "kanban" : "task-results"}
        aria-busy={!!pending}
      >
        {resource.state === "ready" &&
          keys.map((column) => {
            const page = columns[column];
            if (!page) return null;
            const items =
              pending && view === "board"
                ? projectedCards(page.items, column, pending, cards)
                : page.items;
            return (
              <section
                className="tile task-column"
                key={column}
                aria-label={column === "list" ? "Tasks" : statusLabel[column]}
                onDragOver={(event) => {
                  if (
                    column !== "list" &&
                    dragging.current &&
                    isComplete(column)
                  )
                    event.preventDefault();
                }}
                onDrop={(event) => {
                  if (column !== "list" && isComplete(column))
                    drop(event, column, { kind: "last" });
                }}
              >
                {column !== "list" && (
                  <h3 data-column-heading={column} tabIndex={-1}>
                    {statusLabel[column]}
                  </h3>
                )}
                {items.length === 0 && <p>No tasks in this view.</p>}
                <ul>
                  {items.map((task) => (
                    <li
                      key={task.id}
                      className="task-card"
                      draggable={
                        view === "board" &&
                        canWrite &&
                        !pending &&
                        (task.actions.move_status || task.actions.reorder)
                      }
                      onDragStart={(event) => {
                        dragging.current = task.id;
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData("text/plain", task.id);
                      }}
                      onDragEnd={() => {
                        dragging.current = null;
                      }}
                      onDrop={(event) => {
                        if (column !== "list")
                          dropBefore(event, column, items, task);
                      }}
                    >
                      <Link
                        data-task-link={task.id}
                        to={taskPath(scope, task.id)}
                      >
                        {task.title}
                      </Link>
                      <div className="task-card-meta">
                        <span>{priorityLabel[task.priority]} priority</span>
                        {column === "list" && (
                          <span>{statusLabel[task.status]}</span>
                        )}
                        {task.due_date && (
                          <span>
                            Due{" "}
                            <time dateTime={task.due_date}>
                              {task.due_date}
                            </time>
                            {canWrite &&
                              task.status !== "done" &&
                              page.serverDay &&
                              task.due_date < page.serverDay &&
                              " · Overdue"}
                          </span>
                        )}
                      </div>
                      {canWrite && (
                        <MoveControls
                          task={task}
                          column={items}
                          relative={column !== "list" && isComplete(column)}
                          disabled={!!pending || loadingColumn !== undefined}
                          move={(intent) => void move(intent)}
                        />
                      )}
                    </li>
                  ))}
                </ul>
                {page.next_cursor && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={!!pending || loadingColumn !== undefined}
                    onClick={() => void more(column)}
                  >
                    {loadingColumn === column ? "Loading…" : "Load more tasks"}
                  </button>
                )}
              </section>
            );
          })}
      </div>
    </div>
  );
}
