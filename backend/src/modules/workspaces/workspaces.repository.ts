import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Position } from "./workspaces.cursor.ts";
import { nameKey } from "./workspaces.schema.ts";
import type { Role } from "./workspaces.schema.ts";

export type Database = Pick<PoolClient, "query">;
export type Workspace = { id: string; name: string; slug: string; role: Role };
export type Member = {
  user_id: string;
  display_name: string;
  role: Role;
  joined_at: Date;
};
export type Team = {
  id: string;
  workspace_id: string;
  name: string;
  description: string | null;
};
export type ActivityType =
  | "workspace_created"
  | "workspace_updated"
  | "member_left"
  | "member_removed"
  | "member_role_changed"
  | "ownership_transferred"
  | "invitation_issued"
  | "invitation_reissued"
  | "invitation_accepted"
  | "invitation_declined"
  | "invitation_revoked"
  | "team_created"
  | "team_updated"
  | "team_deleted"
  | "team_member_added"
  | "team_member_removed";

export type Activity = {
  id: string;
  type: ActivityType;
  actor_id: string;
  target_id: string | null;
  occurred_at: Date;
};

type WorkspaceFields = { name?: string | undefined; slug?: string | undefined };
type TeamFields = {
  name?: string | undefined;
  description?: string | null | undefined;
};

const workspaceColumns = "w.id, w.name, w.slug, m.role";
const memberColumns = "m.user_id, p.display_name, m.role, m.joined_at";
const teamColumns = "id, workspace_id, name, description";
const pattern = (value: string) => "%" + value.replace(/[!%_]/g, "!$&") + "%";
export const positioned = <T extends { id: string }>(
  rows: (T & { sort_key: string })[],
) =>
  rows.map(({ sort_key, ...item }) => ({
    item,
    position: { key: sort_key, id: item.id },
  }));

export class WorkspaceRepository {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  async lock(id: string) {
    const result = await this.db.query(
      "SELECT id FROM codesync.workspaces WHERE id = $1 FOR UPDATE",
      [id],
    );
    return result.rowCount === 1;
  }

  async list(user: string, q: string, after: Position | null, limit: number) {
    const { rows } = await this.db.query<Workspace & { sort_key: string }>(
      `SELECT ${workspaceColumns}, w.name_key AS sort_key
         FROM codesync.workspace_members m JOIN codesync.workspaces w ON w.id = m.workspace_id
        WHERE m.user_id = $1 AND w.name_key LIKE $2 ESCAPE '!'
          AND ($3::text IS NULL OR (w.name_key, w.id) > ($3, $4::uuid))
        ORDER BY w.name_key, w.id LIMIT $5`,
      [user, pattern(q), after?.key, after?.id, limit],
    );
    return positioned(rows);
  }

  async details(id: string, user: string) {
    const { rows } = await this.db.query<Workspace>(
      `SELECT ${workspaceColumns} FROM codesync.workspaces w
       JOIN codesync.workspace_members m ON m.workspace_id = w.id
       WHERE w.id = $1 AND m.user_id = $2`,
      [id, user],
    );
    return rows[0];
  }

  async create(user: string, name: string, slug: string) {
    const id = randomUUID();
    await this.db.query(
      "INSERT INTO codesync.workspaces (id, name, name_key, slug, created_by) VALUES ($1, $2, $3, $4, $5)",
      [id, name, nameKey(name), slug, user],
    );
    return id;
  }

  async update(id: string, fields: WorkspaceFields) {
    await this.db.query(
      `UPDATE codesync.workspaces SET name = COALESCE($2, name), name_key = COALESCE($3, name_key),
         slug = COALESCE($4, slug), updated_at = clock_timestamp() WHERE id = $1`,
      [
        id,
        fields.name,
        fields.name === undefined ? null : nameKey(fields.name),
        fields.slug,
      ],
    );
  }

  async members(
    id: string,
    team: string | null,
    role: Role | null,
    after: Position | null,
    limit: number,
  ) {
    const { rows } = await this.db.query<Member>(
      `SELECT ${memberColumns} FROM codesync.workspace_members m
         JOIN codesync.profiles p ON p.user_id = m.user_id
       WHERE m.workspace_id = $1 AND ($2::text IS NULL OR m.role = $2)
         AND ($3::uuid IS NULL OR m.user_id > $3)
         AND ($4::uuid IS NULL OR EXISTS (
           SELECT 1 FROM codesync.team_members t
           WHERE t.workspace_id = m.workspace_id AND t.user_id = m.user_id AND t.team_id = $4
         ))
       ORDER BY m.user_id LIMIT $5`,
      [id, role, after?.id, team, limit],
    );
    return rows.map((item) => ({
      item,
      position: { key: "", id: item.user_id },
    }));
  }

  async member(id: string, user: string) {
    const { rows } = await this.db.query<Member>(
      `SELECT ${memberColumns} FROM codesync.workspace_members m
         JOIN codesync.profiles p ON p.user_id = m.user_id
       WHERE m.workspace_id = $1 AND m.user_id = $2`,
      [id, user],
    );
    return rows[0];
  }

  async isVerifiedMember(id: string, user: string) {
    const { rows } = await this.db.query(
      `SELECT 1 FROM codesync.workspace_members m
       JOIN codesync.users u ON u.id = m.user_id AND u.verified_at IS NOT NULL
       WHERE m.workspace_id = $1 AND m.user_id = $2`,
      [id, user],
    );
    return rows.length === 1;
  }

  async addMember(id: string, user: string, role: Role) {
    await this.db.query(
      "INSERT INTO codesync.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3)",
      [id, user, role],
    );
  }

  async changeRole(id: string, user: string, role: Role) {
    await this.db.query(
      "UPDATE codesync.workspace_members SET role = $3, updated_at = clock_timestamp() WHERE workspace_id = $1 AND user_id = $2",
      [id, user, role],
    );
  }

  async hasOtherOwner(id: string, user: string) {
    const result = await this.db.query(
      "SELECT 1 FROM codesync.workspace_members WHERE workspace_id = $1 AND role = 'owner' AND user_id <> $2 LIMIT 1",
      [id, user],
    );
    return result.rowCount === 1;
  }

  async removeMember(id: string, user: string) {
    await this.db.query(
      "DELETE FROM codesync.team_members WHERE workspace_id = $1 AND user_id = $2",
      [id, user],
    );
    await this.db.query(
      "DELETE FROM codesync.workspace_members WHERE workspace_id = $1 AND user_id = $2",
      [id, user],
    );
  }

  async teams(id: string, q: string, after: Position | null, limit: number) {
    const { rows } = await this.db.query<Team & { sort_key: string }>(
      `SELECT ${teamColumns}, name_key AS sort_key FROM codesync.teams
       WHERE workspace_id = $1 AND name_key LIKE $2 ESCAPE '!'
         AND ($3::text IS NULL OR (name_key, id) > ($3, $4::uuid))
       ORDER BY name_key, id LIMIT $5`,
      [id, pattern(q), after?.key, after?.id, limit],
    );
    return positioned(rows);
  }

  async team(id: string, team: string) {
    const { rows } = await this.db.query<Team>(
      `SELECT ${teamColumns} FROM codesync.teams WHERE workspace_id = $1 AND id = $2`,
      [id, team],
    );
    return rows[0];
  }

  async createTeam(id: string, name: string, description: string | null) {
    const { rows } = await this.db.query<Team>(
      `INSERT INTO codesync.teams (id, workspace_id, name, name_key, description)
       VALUES ($1, $2, $3, $4, $5) RETURNING ${teamColumns}`,
      [randomUUID(), id, name, nameKey(name), description],
    );
    return rows[0]!;
  }

  async updateTeam(id: string, team: string, fields: TeamFields) {
    const { rows } = await this.db.query<Team>(
      `UPDATE codesync.teams SET name = COALESCE($3, name), name_key = COALESCE($4, name_key),
         description = CASE WHEN $5::boolean THEN $6 ELSE description END, updated_at = clock_timestamp()
       WHERE workspace_id = $1 AND id = $2 RETURNING ${teamColumns}`,
      [
        id,
        team,
        fields.name,
        fields.name === undefined ? null : nameKey(fields.name),
        fields.description !== undefined,
        fields.description,
      ],
    );
    return rows[0]!;
  }

  async deleteTeam(id: string, team: string) {
    await this.db.query(
      "DELETE FROM codesync.team_members WHERE workspace_id = $1 AND team_id = $2",
      [id, team],
    );
    await this.db.query(
      "DELETE FROM codesync.teams WHERE workspace_id = $1 AND id = $2",
      [id, team],
    );
  }

  async addTeamMember(id: string, team: string, user: string) {
    const result = await this.db.query(
      `INSERT INTO codesync.team_members (workspace_id, team_id, user_id)
       VALUES ($1, $2, $3) ON CONFLICT (team_id, user_id) DO NOTHING`,
      [id, team, user],
    );
    return result.rowCount === 1;
  }

  async removeTeamMember(id: string, team: string, user: string) {
    const result = await this.db.query(
      "DELETE FROM codesync.team_members WHERE workspace_id = $1 AND team_id = $2 AND user_id = $3",
      [id, team, user],
    );
    return result.rowCount === 1;
  }

  async record(
    id: string,
    actor: string,
    type: ActivityType,
    target: string | null = null,
  ) {
    await this.db.query(
      "INSERT INTO codesync.workspace_activity (id, workspace_id, actor_id, target_id, type) VALUES ($1, $2, $3, $4, $5)",
      [randomUUID(), id, actor, target, type],
    );
  }

  async activity(
    id: string,
    days: number,
    after: Position | null,
    limit: number,
  ) {
    const { rows } = await this.db.query<Activity & { sort_key: string }>(
      `SELECT id, type, actor_id, target_id, occurred_at, occurred_at::text AS sort_key
       FROM codesync.workspace_activity
       WHERE workspace_id = $1 AND occurred_at >= statement_timestamp() - make_interval(days => $2)
         AND ($3::timestamptz IS NULL OR (occurred_at, id) < ($3, $4::uuid))
       ORDER BY occurred_at DESC, id DESC LIMIT $5`,
      [id, days, after?.key, after?.id, limit],
    );
    return positioned(rows);
  }
}
