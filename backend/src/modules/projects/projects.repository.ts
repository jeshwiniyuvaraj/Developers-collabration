import { randomUUID } from "node:crypto";
import type { Position } from "../workspaces/workspaces.cursor.ts";
import type { Database } from "../workspaces/workspaces.repository.ts";
import { nameKey } from "../workspaces/workspaces.schema.ts";
import type {
  MilestoneCreate,
  MilestoneStatus,
  MilestoneUpdate,
  ProjectCreate,
  ProjectList,
  ProjectRole,
  ProjectStatus,
  ProjectUpdate,
} from "./projects.schema.ts";

export type ProjectScope = { workspace_id: string; id: string };
export type Project = ProjectScope & {
  name: string;
  description: string | null;
  deadline: string | null;
  status: ProjectStatus;
  archive_state: "active" | "archived";
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
};
export type Milestone = {
  id: string;
  project_id: string;
  title: string;
  due_date: string;
  status: MilestoneStatus;
  created_at: Date;
  updated_at: Date;
};
export type ProjectMember = {
  user_id: string;
  display_name: string;
  role: ProjectRole;
  assigned_at: Date;
  updated_at: Date;
};

const projectColumns = `p.id, p.workspace_id, p.name, to_char(p.deadline, 'YYYY-MM-DD') AS deadline,
  p.status, CASE WHEN p.archived_at IS NULL THEN 'active' ELSE 'archived' END AS archive_state,
  p.archived_at, p.created_at, p.updated_at`;
const memberColumns =
  "m.user_id, u.display_name, m.role, m.assigned_at, m.updated_at";
const milestoneColumns = `m.id, m.project_id, m.title, to_char(m.due_date, 'YYYY-MM-DD') AS due_date,
  m.status, m.created_at, m.updated_at`;
const eligibleMembers = `FROM codesync.project_members m
  JOIN codesync.workspace_members w USING (workspace_id, user_id)
  JOIN codesync.users a ON a.id = m.user_id AND a.verified_at IS NOT NULL
  JOIN codesync.profiles u ON u.user_id = m.user_id`;
const milestoneTable = "codesync.milestones";

export class ProjectsRepository {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  async hint(id: string, item: "project" | "milestone") {
    const { rows } = await this.db.query<ProjectScope>(
      item === "project"
        ? "SELECT workspace_id, id FROM codesync.projects WHERE id = $1"
        : `SELECT p.workspace_id, p.id FROM codesync.projects p
           JOIN codesync.milestones m ON m.project_id = p.id WHERE m.id = $1`,
      [id],
    );
    return rows[0];
  }

  async project(scope: ProjectScope, lock = false) {
    const { rows } = await this.db.query<Project>(
      `SELECT ${projectColumns}, p.description FROM codesync.projects p
       WHERE p.workspace_id = $1 AND p.id = $2 ${lock ? "FOR UPDATE" : ""}`,
      [scope.workspace_id, scope.id],
    );
    return rows[0];
  }

  async list(
    input: ProjectList,
    user: string,
    q: string,
    after: Position | null,
    limit: number,
  ) {
    const { rows } = await this.db.query<
      Omit<Project, "description"> & { cursor_key: string }
    >(
      `SELECT ${projectColumns}, p.created_at::text AS cursor_key
       FROM codesync.projects p
       JOIN codesync.workspace_members w ON w.workspace_id = p.workspace_id AND w.user_id = $2
       WHERE p.workspace_id = $1 AND (w.role IN ('owner', 'admin') OR EXISTS (
         SELECT 1 FROM codesync.project_members pm
         WHERE pm.workspace_id = p.workspace_id AND pm.project_id = p.id AND pm.user_id = $2
       ))
       AND ($3::text = '' OR p.name_key LIKE $3 ESCAPE chr(92))
       AND ($4::text = 'all' OR (p.archived_at IS NULL) = ($4 = 'active'))
       AND ($5::text IS NULL OR p.status = $5)
       AND ($6::date IS NULL OR p.deadline >= $6)
       AND ($7::date IS NULL OR p.deadline <= $7)
       AND ($8::timestamptz IS NULL OR (p.created_at, p.id) < ($8, $9::uuid))
       ORDER BY p.created_at DESC, p.id DESC LIMIT $10`,
      [
        input.workspace_id,
        user,
        q ? `%${q.replace(/[\\%_]/g, "\\$&")}%` : "",
        input.archive_state,
        input.status,
        input.deadline_from,
        input.deadline_to,
        after?.key,
        after?.id,
        limit,
      ],
    );
    return rows.map(({ cursor_key, ...item }) => ({
      item,
      position: { key: cursor_key, id: item.id },
    }));
  }

  async insert(input: ProjectCreate) {
    const id = randomUUID();
    await this.db.query(
      `INSERT INTO codesync.projects (id, workspace_id, name, name_key, description, deadline)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        id,
        input.workspace_id,
        input.name,
        nameKey(input.name),
        input.description,
        input.deadline,
      ],
    );
    return { workspace_id: input.workspace_id, id };
  }

  async update(current: Project, fields: ProjectUpdate) {
    const name = fields.name ?? current.name;
    await this.db.query(
      `UPDATE codesync.projects SET name = $3, name_key = $4, description = $5,
       deadline = $6, status = $7, updated_at = clock_timestamp()
       WHERE workspace_id = $1 AND id = $2`,
      [
        current.workspace_id,
        current.id,
        name,
        nameKey(name),
        fields.description === undefined
          ? current.description
          : fields.description,
        fields.deadline === undefined ? current.deadline : fields.deadline,
        fields.status ?? current.status,
      ],
    );
  }

  async archive(scope: ProjectScope) {
    await this.db.query(
      `UPDATE codesync.projects SET archived_at = statement_timestamp(), updated_at = statement_timestamp()
       WHERE workspace_id = $1 AND id = $2 AND archived_at IS NULL`,
      [scope.workspace_id, scope.id],
    );
  }

  async member(scope: ProjectScope, user: string) {
    const { rows } = await this.db.query<ProjectMember>(
      `SELECT ${memberColumns} ${eligibleMembers}
       WHERE m.workspace_id = $1 AND m.project_id = $2 AND m.user_id = $3`,
      [scope.workspace_id, scope.id, user],
    );
    return rows[0];
  }

  async members(scope: ProjectScope, after: Position | null, limit: number) {
    const { rows } = await this.db.query<ProjectMember>(
      `SELECT ${memberColumns} ${eligibleMembers}
       WHERE m.workspace_id = $1 AND m.project_id = $2 AND ($3::uuid IS NULL OR m.user_id > $3)
       ORDER BY m.user_id LIMIT $4`,
      [scope.workspace_id, scope.id, after?.id, limit],
    );
    return rows.map((item) => ({
      item,
      position: { key: "", id: item.user_id },
    }));
  }

  async hasOtherLead(scope: ProjectScope, target: string) {
    const { rows } = await this.db.query(
      `SELECT 1 ${eligibleMembers}
       WHERE m.workspace_id = $1 AND m.project_id = $2 AND m.user_id <> $3 AND m.role = 'lead'
       LIMIT 1`,
      [scope.workspace_id, scope.id, target],
    );
    return rows.length > 0;
  }

  async addMember(scope: ProjectScope, user: string, role: ProjectRole) {
    const result = await this.db.query(
      `INSERT INTO codesync.project_members (workspace_id, project_id, user_id, role)
       VALUES ($1, $2, $3, $4) ON CONFLICT (project_id, user_id) DO NOTHING`,
      [scope.workspace_id, scope.id, user, role],
    );
    return result.rowCount === 1;
  }

  async changeRole(scope: ProjectScope, user: string, role: ProjectRole) {
    await this.db.query(
      `UPDATE codesync.project_members SET role = $4, updated_at = clock_timestamp()
       WHERE workspace_id = $1 AND project_id = $2 AND user_id = $3`,
      [scope.workspace_id, scope.id, user, role],
    );
  }

  async removeMember(scope: ProjectScope, user: string) {
    await this.db.query(
      "DELETE FROM codesync.project_members WHERE workspace_id = $1 AND project_id = $2 AND user_id = $3",
      [scope.workspace_id, scope.id, user],
    );
  }

  async lockExitProjects(workspace: string, user: string) {
    const { rows } = await this.db.query<
      ProjectScope & { archived_at: Date | null; role: ProjectRole }
    >(
      `SELECT p.id, p.workspace_id, p.archived_at, m.role FROM codesync.projects p
       JOIN codesync.project_members m ON m.workspace_id = p.workspace_id AND m.project_id = p.id
       WHERE p.workspace_id = $1 AND m.user_id = $2 ORDER BY p.id FOR UPDATE OF p`,
      [workspace, user],
    );
    return rows;
  }

  async milestone(scope: ProjectScope, id: string) {
    const { rows } = await this.db.query<Milestone>(
      `SELECT ${milestoneColumns} FROM ${milestoneTable} m
       JOIN codesync.projects p ON p.id = m.project_id
       WHERE p.workspace_id = $1 AND p.id = $2 AND m.id = $3`,
      [scope.workspace_id, scope.id, id],
    );
    return rows[0];
  }

  async milestones(scope: ProjectScope, after: Position | null, limit: number) {
    const { rows } = await this.db.query<Milestone>(
      `SELECT ${milestoneColumns} FROM ${milestoneTable} m
       JOIN codesync.projects p ON p.id = m.project_id
       WHERE p.workspace_id = $1 AND p.id = $2
         AND ($3::date IS NULL OR (m.due_date, m.id) > ($3, $4::uuid))
       ORDER BY m.due_date, m.id LIMIT $5`,
      [scope.workspace_id, scope.id, after?.key, after?.id, limit],
    );
    return rows.map((item) => ({
      item,
      position: { key: item.due_date, id: item.id },
    }));
  }

  async insertMilestone(scope: ProjectScope, fields: MilestoneCreate) {
    const id = randomUUID();
    await this.db.query(
      `INSERT INTO ${milestoneTable} (id, project_id, title, due_date)
       SELECT $3, id, $4, $5 FROM codesync.projects WHERE workspace_id = $1 AND id = $2`,
      [scope.workspace_id, scope.id, id, fields.title, fields.due_date],
    );
    return id;
  }

  async updateMilestone(
    scope: ProjectScope,
    current: Milestone,
    fields: MilestoneUpdate,
  ) {
    await this.db.query(
      `UPDATE ${milestoneTable} m SET title = $4, due_date = $5, status = $6, updated_at = clock_timestamp()
       FROM codesync.projects p WHERE p.workspace_id = $1 AND p.id = $2 AND m.project_id = p.id AND m.id = $3`,
      [
        scope.workspace_id,
        scope.id,
        current.id,
        fields.title ?? current.title,
        fields.due_date ?? current.due_date,
        fields.status ?? current.status,
      ],
    );
  }
}
