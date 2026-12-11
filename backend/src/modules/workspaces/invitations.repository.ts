import { randomUUID } from "node:crypto";
import type { Position } from "./workspaces.cursor.ts";
import { positioned } from "./workspaces.repository.ts";
import type { Database } from "./workspaces.repository.ts";
import type { InviteRole, Role } from "./workspaces.schema.ts";

type Status = "pending" | "accepted" | "declined" | "expired" | "revoked";
export type Invitation = {
  id: string;
  workspace_id: string;
  email: string;
  role: InviteRole;
  status: Status;
  issued_at: Date;
  expires_at: Date;
  resolved_at: Date | null;
};
type StoredInvitation = Invitation & {
  invited_by: string;
  token_hash: Buffer;
  live: boolean;
};
const columns =
  "id, workspace_id, email, role, status, issued_at, expires_at, resolved_at";

export class InvitationRepository {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  async resolveWorkspace(id: string, user: string, recipient: string | null) {
    const { rows } = await this.db.query<{ workspace_id: string }>(
      `SELECT i.workspace_id FROM codesync.invitations i WHERE i.id = $1 AND (
         ($3::text IS NOT NULL AND i.email = $3) OR ($3::text IS NULL AND EXISTS (
           SELECT 1 FROM codesync.workspace_members m
           WHERE m.workspace_id = i.workspace_id AND m.user_id = $2
             AND (m.role = 'owner' OR (m.role = 'admin' AND i.role = 'member'))
         )))`,
      [id, user, recipient],
    );
    return rows[0]?.workspace_id;
  }

  async verifiedEmail(user: string) {
    const { rows } = await this.db.query<{ email: string }>(
      "SELECT email FROM codesync.users WHERE id = $1 AND verified_at IS NOT NULL",
      [user],
    );
    return rows[0]?.email;
  }

  async lock(workspace: string, id: string) {
    const { rows } = await this.db.query<StoredInvitation>(
      `SELECT ${columns}, invited_by, token_hash, expires_at > clock_timestamp() AS live
       FROM codesync.invitations WHERE workspace_id = $1 AND id = $2 FOR UPDATE`,
      [workspace, id],
    );
    return rows[0];
  }

  async list(
    workspace: string,
    role: InviteRole | null,
    after: Position | null,
    limit: number,
  ) {
    const { rows } = await this.db.query<Invitation & { sort_key: string }>(
      `SELECT ${columns}, issued_at::text AS sort_key FROM codesync.invitations
       WHERE workspace_id = $1 AND status = 'pending' AND expires_at > statement_timestamp()
         AND ($2::text IS NULL OR role = $2)
         AND ($3::timestamptz IS NULL OR (issued_at, id) < ($3, $4::uuid))
       ORDER BY issued_at DESC, id DESC LIMIT $5`,
      [workspace, role, after?.key, after?.id, limit],
    );
    return positioned(rows);
  }

  async memberExists(workspace: string, email: string) {
    const result = await this.db.query(
      `SELECT 1 FROM codesync.users u JOIN codesync.workspace_members m ON m.user_id = u.id
       WHERE m.workspace_id = $1 AND u.email = $2`,
      [workspace, email],
    );
    return result.rowCount === 1;
  }

  async expireRecipient(workspace: string, email: string) {
    await this.db.query(
      `UPDATE codesync.invitations SET status = 'expired', resolved_at = expires_at, updated_at = clock_timestamp()
       WHERE workspace_id = $1 AND email = $2 AND status = 'pending' AND expires_at <= clock_timestamp()`,
      [workspace, email],
    );
  }

  async hasPending(workspace: string, email: string) {
    const result = await this.db.query(
      "SELECT 1 FROM codesync.invitations WHERE workspace_id = $1 AND email = $2 AND status = 'pending'",
      [workspace, email],
    );
    return result.rowCount === 1;
  }

  async create(
    workspace: string,
    email: string,
    role: InviteRole,
    issuer: string,
    digest: Buffer,
    ttl: number,
  ) {
    const { rows } = await this.db.query<Invitation>(
      `WITH time AS MATERIALIZED (SELECT clock_timestamp() AS issued)
       INSERT INTO codesync.invitations
         (id, workspace_id, email, role, invited_by, token_hash, issued_at, expires_at)
       SELECT $1, $2, $3, $4, $5, $6, issued, issued + make_interval(secs => $7) FROM time
       ON CONFLICT (workspace_id, email) WHERE status = 'pending' DO NOTHING RETURNING ${columns}`,
      [randomUUID(), workspace, email, role, issuer, digest, ttl],
    );
    return rows[0];
  }

  async reissue(
    workspace: string,
    id: string,
    issuer: string,
    digest: Buffer,
    ttl: number,
  ) {
    const { rows } = await this.db.query<Invitation>(
      `WITH time AS MATERIALIZED (SELECT clock_timestamp() AS issued)
       UPDATE codesync.invitations SET token_hash = $4, invited_by = $3,
         issued_at = issued, updated_at = issued, expires_at = issued + make_interval(secs => $5)
       FROM time WHERE workspace_id = $1 AND id = $2 RETURNING ${columns}`,
      [workspace, id, issuer, digest, ttl],
    );
    return rows[0]!;
  }

  async current(workspace: string, id: string, digest: Buffer) {
    const result = await this.db.query(
      `SELECT 1 FROM codesync.invitations WHERE workspace_id = $1 AND id = $2
       AND token_hash = $3 AND status = 'pending' AND expires_at > statement_timestamp()`,
      [workspace, id, digest],
    );
    return result.rowCount === 1;
  }

  async close(
    workspace: string,
    id: string,
    status: Exclude<Status, "pending">,
  ) {
    const { rows } = await this.db.query<Invitation>(
      `UPDATE codesync.invitations SET status = $3,
       resolved_at = greatest(issued_at, clock_timestamp()), updated_at = clock_timestamp()
       WHERE workspace_id = $1 AND id = $2 RETURNING ${columns}`,
      [workspace, id, status],
    );
    return rows[0]!;
  }

  async invalidate(workspace: string, user: string, newRole: Role | null) {
    await this.db.query(
      `UPDATE codesync.invitations i SET status = 'revoked',
         resolved_at = greatest(issued_at, clock_timestamp()), updated_at = clock_timestamp()
       WHERE i.workspace_id = $1 AND i.status = 'pending' AND i.expires_at > clock_timestamp() AND (
         (i.invited_by = $2 AND ($3::text IS NULL OR $3 = 'member' OR ($3 = 'admin' AND i.role = 'admin')))
         OR ($3::text IS NULL AND i.email = (SELECT email FROM codesync.users WHERE id = $2))
       )`,
      [workspace, user, newRole],
    );
  }

  async cleanup(invitationDays: number, activityDays: number) {
    await this.db.query(
      `WITH batch AS (
         SELECT id FROM codesync.invitations WHERE status = 'pending' AND expires_at <= statement_timestamp()
         ORDER BY expires_at, id LIMIT 250 FOR UPDATE SKIP LOCKED
       ) UPDATE codesync.invitations i SET status = 'expired', resolved_at = expires_at, updated_at = clock_timestamp()
       FROM batch WHERE i.id = batch.id`,
    );
    await this.db.query(
      `WITH batch AS (
         SELECT id FROM codesync.invitations WHERE resolved_at < statement_timestamp() - make_interval(days => $1)
         ORDER BY resolved_at, id LIMIT 250 FOR UPDATE SKIP LOCKED
       ) DELETE FROM codesync.invitations i USING batch WHERE i.id = batch.id`,
      [invitationDays],
    );
    await this.db.query(
      `WITH batch AS (
         SELECT id FROM codesync.workspace_activity WHERE occurred_at < statement_timestamp() - make_interval(days => $1)
         ORDER BY occurred_at, id LIMIT 250
       ) DELETE FROM codesync.workspace_activity a USING batch WHERE a.id = batch.id`,
      [activityDays],
    );
  }
}
