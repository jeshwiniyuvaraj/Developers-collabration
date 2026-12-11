import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { ProjectScope } from "../projects/projects.repository.ts";
import type { Position } from "../workspaces/workspaces.cursor.ts";
import { nameKey } from "../workspaces/workspaces.schema.ts";
import { batchLimit, checkBatch, orderConflict } from "./tasks.policy.ts";
import type { Item, Ranked } from "./tasks.policy.ts";
import type {
  Priority,
  SprintList,
  SprintStatus,
  Status,
  TaskList,
} from "./tasks.schema.ts";

export type TaskFields = {
  title: string;
  description: string | null;
  assignee_id: string | null;
  priority: Priority;
  due_date: string | null;
  status: Status;
  sprint_id: string | null;
};
export type TaskRow = TaskFields &
  Ranked & {
    project_id: string;
    created_by: string;
    version: number;
    created_at: Date;
    updated_at: Date;
    sprint_status: SprintStatus | null;
  };
export type SprintFields = {
  name: string;
  start_date: string;
  end_date: string;
  status: SprintStatus;
};
export type SprintRow = SprintFields & {
  id: string;
  project_id: string;
  created_by: string;
  version: number;
  created_at: Date;
  updated_at: Date;
  closed_at: Date | null;
  closed_completed_task_count: number | null;
  closed_total_eligible_task_count: number | null;
};
type Counts = {
  completed_task_count: number;
  total_eligible_task_count: number;
};
export type SprintProgressRow = SprintRow & Counts & { as_of: Date };
export type TaskEvent = {
  id: string;
  project_id: string;
  task_id: string;
  actor_id: string;
  old_status: Status;
  new_status: Status;
  task_version: number;
  created_at: Date;
};

const taskColumns = `t.id, t.project_id, t.sprint_id, t.assignee_id, t.created_by, t.title,
  t.description, t.status, t.priority, to_char(t.due_date, 'YYYY-MM-DD') AS due_date,
  t.position::text, t.version, t.created_at, t.updated_at`;
const sprintColumns = `s.id, s.project_id, s.name, to_char(s.start_date, 'YYYY-MM-DD') AS start_date,
  to_char(s.end_date, 'YYYY-MM-DD') AS end_date, s.status, s.version, s.created_by,
  s.created_at, s.updated_at, s.closed_at, s.closed_completed_task_count, s.closed_total_eligible_task_count`;
const ordinal = `CASE t.status WHEN 'backlog' THEN 0 WHEN 'todo' THEN 1 WHEN 'in_progress' THEN 2 ELSE 3 END`;
const tables = { task: "codesync.tasks", sprint: "codesync.sprints" } as const;
const pattern = (q?: string) =>
  q ? "%" + q.replace(/[\\%_]/g, "\\$&") + "%" : null;

export class TasksRepository {
  private readonly db: PoolClient;
  constructor(db: PoolClient) {
    this.db = db;
  }

  async hint(kind: Item, id: string) {
    const { rows } = await this.db.query<ProjectScope>(
      `SELECT p.workspace_id, p.id FROM ${tables[kind]} i
       JOIN codesync.projects p ON p.id = i.project_id WHERE i.id = $1`,
      [id],
    );
    return rows[0];
  }

  async task(project: string, id: string) {
    const { rows } = await this.db.query<TaskRow>(
      `SELECT ${taskColumns}, s.status AS sprint_status FROM codesync.tasks t
       LEFT JOIN codesync.sprints s ON (s.project_id, s.id) = (t.project_id, t.sprint_id)
       WHERE t.project_id = $1 AND t.id = $2 AND t.deleted_at IS NULL`,
      [project, id],
    );
    return rows[0];
  }

  async sprint(project: string, id: string) {
    const { rows } = await this.db.query<SprintRow>(
      `SELECT ${sprintColumns} FROM codesync.sprints s WHERE s.project_id = $1 AND s.id = $2`,
      [project, id],
    );
    return rows[0];
  }

  async lockSprints(project: string, ids: (string | null)[]) {
    const sprintIds = ids.filter((id) => id !== null);
    if (!sprintIds.length) return new Map<string, SprintRow>();
    const { rows } = await this.db.query<SprintRow>(
      `SELECT ${sprintColumns} FROM codesync.sprints s WHERE s.project_id = $1 AND s.id = ANY($2::uuid[])
       ORDER BY s.id FOR UPDATE`,
      [project, sprintIds],
    );
    return new Map(rows.map((row) => [row.id, row]));
  }

  async lockTasks(project: string, ids: string[]) {
    checkBatch(ids.length);
    if (!ids.length) return;
    await this.db.query(
      `SELECT id FROM codesync.tasks WHERE project_id = $1 AND id = ANY($2::uuid[])
       AND deleted_at IS NULL ORDER BY id FOR UPDATE`,
      [project, ids],
    );
  }

  async column(
    project: string,
    sprint: string | null,
    status: Status,
    tail = false,
  ) {
    const { rows } = await this.db.query<Ranked>(
      `SELECT id, position::text FROM codesync.tasks WHERE project_id = $1 AND order_scope = $2
       AND status = $3 AND deleted_at IS NULL
       ORDER BY codesync.tasks.position ${tail ? "DESC, id DESC" : ", id"} LIMIT $4`,
      [project, sprint ?? "backlog", status, tail ? 1 : batchLimit + 1],
    );
    checkBatch(rows.length);
    return rows;
  }

  async ranks(project: string, ranks: { id: string; position: bigint }[]) {
    if (!ranks.length) return;
    await this.db.query(
      "SET CONSTRAINTS codesync.tasks_live_position_key DEFERRED",
    );
    await this.db.query(
      `UPDATE codesync.tasks t SET position = rank.position
       FROM unnest($2::uuid[], $3::bigint[]) AS rank(id, position)
       WHERE t.project_id = $1 AND t.id = rank.id AND t.deleted_at IS NULL`,
      [
        project,
        ranks.map((rank) => rank.id),
        ranks.map((rank) => rank.position.toString()),
      ],
    );
  }

  async checkRanks() {
    await this.db.query(
      "SET CONSTRAINTS codesync.tasks_live_position_key IMMEDIATE",
    );
  }

  async insertTask(
    project: string,
    id: string,
    actor: string,
    data: TaskFields,
    rank: bigint,
  ) {
    const { rows } = await this.db.query<TaskRow>(
      `INSERT INTO codesync.tasks AS t
       (project_id, id, created_by, title, title_key, description, assignee_id, priority, due_date, status, sprint_id, position)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING ${taskColumns}, NULL::text AS sprint_status`,
      [
        project,
        id,
        actor,
        data.title,
        nameKey(data.title),
        data.description,
        data.assignee_id,
        data.priority,
        data.due_date,
        data.status,
        data.sprint_id,
        rank.toString(),
      ],
    );
    const task = rows[0];
    if (!task) throw new Error("Missing inserted task");
    return task;
  }

  async updateTask(
    project: string,
    id: string,
    version: number,
    data: TaskFields,
    rank: bigint,
    sprintStatus: SprintStatus | null,
  ) {
    const { rows } = await this.db.query<TaskRow & { event_time: string }>(
      `UPDATE codesync.tasks AS t SET title=$4, title_key=$5, description=$6, assignee_id=$7, priority=$8,
       due_date=$9, status=$10, sprint_id=$11, position=$12, updated_at=GREATEST(clock_timestamp(),updated_at),
       version=version+1 WHERE project_id=$1 AND id=$2 AND version=$3 AND deleted_at IS NULL
       RETURNING ${taskColumns}, $13::text AS sprint_status, updated_at::text AS event_time`,
      [
        project,
        id,
        version,
        data.title,
        nameKey(data.title),
        data.description,
        data.assignee_id,
        data.priority,
        data.due_date,
        data.status,
        data.sprint_id,
        rank.toString(),
        sprintStatus,
      ],
    );
    return rows[0];
  }

  async deleteTask(project: string, id: string, version: number) {
    const result = await this.db.query(
      `UPDATE codesync.tasks SET deleted_at=GREATEST(statement_timestamp(),updated_at),
       updated_at=GREATEST(statement_timestamp(),updated_at), assignee_id=NULL, position=NULL, version=version+1
       WHERE project_id=$1 AND id=$2 AND version=$3 AND deleted_at IS NULL`,
      [project, id, version],
    );
    return result.rowCount === 1;
  }

  async insertEvents(
    project: string,
    actor: string,
    time: string,
    events: {
      id: string;
      from: Status;
      to: Status;
      version: number;
    }[],
  ) {
    if (!events.length) return;
    await this.db.query(
      `INSERT INTO codesync.task_events (project_id, actor_id, created_at, id, task_id, old_status, new_status, task_version)
       SELECT $1,$2,$3,e.* FROM unnest($4::uuid[], $5::uuid[], $6::text[], $7::text[], $8::integer[]) e`,
      [
        project,
        actor,
        time,
        events.map(() => randomUUID()),
        events.map((event) => event.id),
        events.map((event) => event.from),
        events.map((event) => event.to),
        events.map((event) => event.version),
      ],
    );
  }

  async listTasks(input: TaskList, after: Position | null, limit: number) {
    const board = input.view === "board";
    const fixedColumn = board && input.status !== undefined;
    const filter = `FROM codesync.tasks t LEFT JOIN codesync.sprints s
      ON (s.project_id,s.id)=(t.project_id,t.sprint_id)
      WHERE t.project_id=$1 AND t.deleted_at IS NULL
      AND ($2::text IS NULL OR t.order_scope=$2)
      AND ($3::text IS NULL OR t.status=$3) AND ($4::text IS NULL OR t.priority=$4)
      AND ($5::text IS NULL OR ($5='unassigned' AND t.assignee_id IS NULL) OR t.assignee_id=NULLIF($5,'unassigned')::uuid)
      AND ($6::date IS NULL OR t.due_date >= $6) AND ($7::date IS NULL OR t.due_date <= $7)
      AND ($8::text IS NULL OR t.title_key LIKE $8 ESCAPE chr(92))`;
    const params = [
      input.project_id,
      input.sprint_id,
      input.status,
      input.priority,
      input.assignee_id,
      input.due_from,
      input.due_to,
      pattern(input.q),
    ];
    const key = board
      ? `(${ordinal})::text || ':' || t.position::text`
      : "t.created_at::text";
    if (board && after) {
      const boundary = await this.db.query(
        `SELECT 1 ${filter} AND t.id=$9 AND (${key})=$10`,
        [...params, after.id, after.key],
      );
      if (!boundary.rowCount) throw orderConflict();
    }
    const cursor = fixedColumn
      ? "($9::text IS NULL OR (t.position, t.id) > (split_part($9, ':', 2)::bigint, $10::uuid))"
      : board
        ? `($9::text IS NULL OR (${ordinal}, t.position, t.id) > (split_part($9, ':', 1)::int, split_part($9, ':', 2)::bigint, $10::uuid))`
        : "($9::text IS NULL OR (t.created_at, t.id) < ($9::timestamptz, $10::uuid))";
    const order = fixedColumn
      ? "t.position, t.id"
      : board
        ? `${ordinal}, t.position, t.id`
        : "t.created_at DESC, t.id DESC";
    const { rows } = await this.db.query<TaskRow & { cursor_key: string }>(
      `SELECT ${taskColumns}, s.status AS sprint_status, ${key} AS cursor_key ${filter}
       AND ${cursor} ORDER BY ${order} LIMIT $11`,
      [...params, after?.key, after?.id, limit],
    );
    return rows.map((row) => ({
      item: row,
      position: { key: row.cursor_key, id: row.id },
    }));
  }

  async events(
    project: string,
    task: string,
    after: Position | null,
    limit: number,
  ) {
    const { rows } = await this.db.query<TaskEvent & { cursor_key: string }>(
      `SELECT id, project_id, task_id, actor_id, old_status, new_status, task_version, created_at,
       created_at::text AS cursor_key FROM codesync.task_events WHERE project_id=$1 AND task_id=$2
       AND ($3::timestamptz IS NULL OR (created_at,id)<($3,$4::uuid))
       ORDER BY created_at DESC,id DESC LIMIT $5`,
      [project, task, after?.key, after?.id, limit],
    );
    return rows.map(({ cursor_key, ...item }) => ({
      item,
      position: { key: cursor_key, id: item.id },
    }));
  }

  async insertSprint(
    project: string,
    id: string,
    actor: string,
    data: Omit<SprintFields, "status">,
  ) {
    await this.db.query(
      "INSERT INTO codesync.sprints (project_id,id,created_by,name,start_date,end_date) VALUES ($1,$2,$3,$4,$5,$6)",
      [project, id, actor, data.name, data.start_date, data.end_date],
    );
  }

  async hasActive(project: string) {
    const result = await this.db.query(
      "SELECT id FROM codesync.sprints WHERE project_id=$1 AND status='active'",
      [project],
    );
    return !!result.rowCount;
  }

  async updateSprint(row: SprintRow, data: SprintFields) {
    const result = await this.db.query(
      `UPDATE codesync.sprints SET name=$4,start_date=$5,end_date=$6,status=$7,version=version+1,
       updated_at=GREATEST(clock_timestamp(),updated_at) WHERE project_id=$1 AND id=$2 AND version=$3`,
      [
        row.project_id,
        row.id,
        row.version,
        data.name,
        data.start_date,
        data.end_date,
        data.status,
      ],
    );
    return result.rowCount === 1;
  }

  private async progressRows(
    project: string,
    id?: string,
    status?: SprintStatus,
    after?: Position | null,
    limit = 1,
  ) {
    const { rows } = await this.db.query<SprintProgressRow>(
      `WITH page AS (
        SELECT ${sprintColumns} FROM codesync.sprints s WHERE s.project_id=$1
          AND ($2::uuid IS NULL OR s.id=$2) AND ($3::text IS NULL OR s.status=$3)
          AND ($4::date IS NULL OR (s.start_date,s.id)<($4,$5::uuid))
        ORDER BY s.start_date DESC,s.id DESC LIMIT $6
      ), totals AS (
        SELECT t.sprint_id, count(*)::int AS total_eligible_task_count,
          count(*) FILTER (WHERE t.status='done')::int AS completed_task_count
        FROM codesync.tasks t JOIN page p ON p.id=t.sprint_id AND p.status<>'closed'
        WHERE t.project_id=$1 AND t.deleted_at IS NULL GROUP BY t.sprint_id
      )
      SELECT p.*, COALESCE(c.completed_task_count,0) AS completed_task_count,
        COALESCE(c.total_eligible_task_count,0) AS total_eligible_task_count,
        statement_timestamp() AS as_of FROM page p LEFT JOIN totals c ON c.sprint_id=p.id
      ORDER BY p.start_date DESC,p.id DESC`,
      [project, id, status, after?.key, after?.id, limit],
    );
    return rows;
  }
  async sprintProgress(project: string, id: string) {
    return (await this.progressRows(project, id))[0];
  }
  async listSprints(input: SprintList, after: Position | null, limit: number) {
    const rows = await this.progressRows(
      input.project_id,
      undefined,
      input.status,
      after,
      limit,
    );
    return rows.map((item) => ({
      item,
      position: { key: item.start_date, id: item.id },
    }));
  }

  async closureTasks(project: string, id: string) {
    const { rows } = await this.db.query<
      Pick<TaskRow, "id" | "position" | "status" | "version">
    >(
      `SELECT id, position::text,status,version FROM codesync.tasks t
       WHERE project_id=$1 AND sprint_id=$2 AND deleted_at IS NULL
       ORDER BY ${ordinal},t.position,t.id LIMIT $3`,
      [project, id, batchLimit + 1],
    );
    checkBatch(rows.length);
    return rows;
  }

  async operationTime(project: string, sprint: string) {
    const result = await this.db.query<{ time: string }>(
      `SELECT GREATEST(clock_timestamp(), s.updated_at,
       (SELECT max(t.updated_at) FROM codesync.tasks t WHERE t.project_id=$1 AND t.sprint_id=$2
        AND t.deleted_at IS NULL))::text AS time FROM codesync.sprints s WHERE s.project_id=$1 AND s.id=$2`,
      [project, sprint],
    );
    const row = result.rows[0];
    if (!row) throw new Error("Missing closure timestamp");
    return row.time;
  }

  async transferUnfinished(
    project: string,
    time: string,
    batch: { id: string; version: number; position: bigint }[],
  ) {
    if (!batch.length) return;
    const result = await this.db.query(
      `UPDATE codesync.tasks t SET sprint_id=NULL,status='backlog',position=b.position,updated_at=$2,version=t.version+1
       FROM unnest($3::uuid[], $4::integer[], $5::bigint[]) b(id,version,position)
       WHERE t.project_id=$1 AND t.id=b.id AND t.version=b.version AND t.deleted_at IS NULL`,
      [
        project,
        time,
        batch.map((task) => task.id),
        batch.map((task) => task.version),
        batch.map((task) => task.position.toString()),
      ],
    );
    if (result.rowCount !== batch.length)
      throw new Error("Incomplete sprint transfer");
  }

  async closeSprint(
    row: SprintRow,
    time: string,
    completed: number,
    total: number,
  ) {
    const result = await this.db.query(
      `UPDATE codesync.sprints SET status='closed',updated_at=$4,closed_at=$4,
       closed_completed_task_count=$5,closed_total_eligible_task_count=$6,version=version+1
       WHERE project_id=$1 AND id=$2 AND version=$3 AND status='active'`,
      [row.project_id, row.id, row.version, time, completed, total],
    );
    if (result.rowCount !== 1) throw new Error("Incomplete sprint closure");
  }

  async clearAssignee(project: string, user: string) {
    const { rows } = await this.db.query<{ id: string }>(
      `SELECT id FROM codesync.tasks WHERE project_id=$1 AND assignee_id=$2 AND deleted_at IS NULL
       ORDER BY id LIMIT $3 FOR UPDATE`,
      [project, user, batchLimit + 1],
    );
    checkBatch(rows.length);
    if (!rows.length) return 0;
    const result = await this.db.query(
      `UPDATE codesync.tasks SET assignee_id=NULL, version=version+1, updated_at=GREATEST(statement_timestamp(),updated_at)
       WHERE project_id=$1 AND assignee_id=$2 AND id=ANY($3::uuid[]) AND deleted_at IS NULL`,
      [project, user, rows.map((row) => row.id)],
    );
    if (result.rowCount !== rows.length)
      throw new Error("Incomplete assignment cleanup");
    return rows.length;
  }
}
