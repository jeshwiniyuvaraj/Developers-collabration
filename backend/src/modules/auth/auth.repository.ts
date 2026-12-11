import type { Pool, PoolClient } from "pg";
import { transaction } from "../../database/pool.ts";

export type Purpose = "verification" | "reset";
export type User = {
  id: string;
  email: string;
  password_hash: string;
  verified_at: Date | null;
};
export type SessionState = {
  authenticated_at: string;
  absolute_expires_at: string;
};
export type SessionRow = {
  user_id: string | null;
  expire: Date;
  sess: SessionState | Record<string, never>;
  verified: boolean | null;
};
type Account = {
  id: string;
  email: string;
  display_name: string;
  email_verified: boolean;
};

const userFields = "id, email, password_hash, verified_at";

class AuthQueries {
  private readonly db: Pool | PoolClient;

  constructor(db: Pool | PoolClient) {
    this.db = db;
  }

  async createUser(user: {
    id: string;
    email: string;
    hash: string;
    displayName: string;
  }) {
    const result = await this.db.query(
      "INSERT INTO codesync.users(id, email, password_hash) VALUES ($1, $2, $3) ON CONFLICT(email) DO NOTHING",
      [user.id, user.email, user.hash],
    );
    if (result.rowCount === 0) return false;
    await this.db.query(
      "INSERT INTO codesync.profiles(user_id, display_name) VALUES ($1, $2)",
      [user.id, user.displayName],
    );
    return true;
  }

  async userByEmail(email: string) {
    const result = await this.db.query<User>(
      `SELECT ${userFields} FROM codesync.users WHERE email = $1`,
      [email],
    );
    return result.rows[0];
  }

  async lockUser(id: string) {
    const { rows } = await this.db.query<User>(
      `SELECT ${userFields} FROM codesync.users WHERE id = $1 FOR NO KEY UPDATE`,
      [id],
    );
    return rows[0];
  }

  async userById(id: string) {
    const { rows } = await this.db.query<User>(
      `SELECT ${userFields} FROM codesync.users WHERE id = $1`,
      [id],
    );
    return rows[0];
  }

  async account(id: string) {
    const { rows } = await this.db.query<Account>(
      `SELECT u.id, u.email, p.display_name, u.verified_at IS NOT NULL AS email_verified
       FROM codesync.users u JOIN codesync.profiles p ON p.user_id = u.id WHERE u.id = $1`,
      [id],
    );
    return rows[0];
  }

  async verifyUser(id: string) {
    await this.db.query(
      "UPDATE codesync.users SET verified_at = statement_timestamp(), updated_at = statement_timestamp() WHERE id = $1",
      [id],
    );
  }

  async changeHash(id: string, hash: string) {
    await this.db.query(
      "UPDATE codesync.users SET password_hash = $2, updated_at = statement_timestamp() WHERE id = $1",
      [id, hash],
    );
  }

  async issueToken(
    id: string,
    userId: string,
    hash: Buffer,
    purpose: Purpose,
    ttl: number,
  ) {
    await this.db.query(
      `INSERT INTO codesync.auth_tokens(id, user_id, token_hash, purpose, created_at, expires_at)
       VALUES ($1, $2, $3, $4, statement_timestamp(), statement_timestamp() + $5 * interval '1 second')`,
      [id, userId, hash, purpose, ttl],
    );
  }

  async canIssue(
    userId: string,
    purpose: Purpose,
    cooldown: number,
    window: number,
    quota: number,
  ) {
    const { rows } = await this.db.query<{ allowed: boolean }>(
      `SELECT COUNT(*) FILTER (WHERE created_at > statement_timestamp() - $4 * interval '1 second') < $5
         AND NOT COALESCE(bool_or(created_at > statement_timestamp() - $3 * interval '1 second'), false) AS allowed
       FROM codesync.auth_tokens
       WHERE user_id = $1 AND purpose = $2
         AND created_at > statement_timestamp() - GREATEST($3::int, $4::int) * interval '1 second'
       `,
      [userId, purpose, cooldown, window, quota],
    );
    return rows[0]?.allowed === true;
  }

  async tokenOwner(hash: Buffer, purpose: Purpose) {
    const { rows } = await this.db.query<{ user_id: string }>(
      `SELECT user_id FROM codesync.auth_tokens
       WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > statement_timestamp()`,
      [hash, purpose],
    );
    return rows[0]?.user_id;
  }

  async claimToken(hash: Buffer, purpose: Purpose, userId: string) {
    const result = await this.db.query(
      `UPDATE codesync.auth_tokens SET used_at = statement_timestamp()
       WHERE token_hash = $1 AND purpose = $2 AND user_id = $3 AND used_at IS NULL
         AND revoked_at IS NULL AND expires_at > statement_timestamp()`,
      [hash, purpose, userId],
    );
    return result.rowCount === 1;
  }

  async revokeTokens(userId: string, purpose: Purpose) {
    await this.db.query(
      `UPDATE codesync.auth_tokens SET revoked_at = statement_timestamp()
       WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > statement_timestamp()`,
      [userId, purpose],
    );
  }

  async session(sidHash: string) {
    const { rows } = await this.db.query<SessionRow>(
      `SELECT s.user_id, s.sess, s.expire, u.verified_at IS NOT NULL AS verified
       FROM codesync.sessions s LEFT JOIN codesync.users u ON u.id = s.user_id
       WHERE s.sid = $1 AND s.expire > statement_timestamp()
         AND (s.user_id IS NULL OR (s.sess->>'absolute_expires_at')::timestamptz > statement_timestamp())`,
      [sidHash],
    );
    return rows[0];
  }

  async createAnonymous(sidHash: string, ttl: number) {
    await this.db.query(
      `INSERT INTO codesync.sessions(sid, sess, expire)
       VALUES ($1, '{}'::json, statement_timestamp() + $2 * interval '1 second')`,
      [sidHash, ttl],
    );
  }

  async createSession(
    sidHash: string,
    userId: string,
    idle: number,
    absolute: number,
    previous?: SessionState,
  ) {
    const { rows } = await this.db.query<{ expire: Date; sess: SessionState }>(
      `WITH times AS (
        SELECT COALESCE($5::timestamptz, statement_timestamp()) AS authenticated_at,
               COALESCE($6::timestamptz, statement_timestamp() + $4 * interval '1 second') AS absolute_expires_at
      )
      INSERT INTO codesync.sessions(sid, user_id, sess, expire)
      SELECT $1, $2, json_build_object('authenticated_at', authenticated_at, 'absolute_expires_at', absolute_expires_at),
        LEAST(absolute_expires_at, statement_timestamp() + $3 * interval '1 second')
      FROM times WHERE absolute_expires_at > statement_timestamp() RETURNING sess, expire`,
      [
        sidHash,
        userId,
        idle,
        absolute,
        previous?.authenticated_at,
        previous?.absolute_expires_at,
      ],
    );
    return rows[0];
  }

  async deleteSession(sidHash: string) {
    const result = await this.db.query(
      "DELETE FROM codesync.sessions WHERE sid = $1 AND expire > statement_timestamp()",
      [sidHash],
    );
    return result.rowCount === 1;
  }

  async revokeSessions(userId: string) {
    await this.db.query("DELETE FROM codesync.sessions WHERE user_id = $1", [
      userId,
    ]);
  }

  async touch(sidHash: string, userId: string, idle: number, throttle: number) {
    await this.db.query(
      `UPDATE codesync.sessions
       SET expire = LEAST((sess->>'absolute_expires_at')::timestamptz, statement_timestamp() + $3::int * interval '1 second')
       WHERE sid = $1 AND user_id = $2 AND expire > statement_timestamp()
         AND expire <= statement_timestamp() + ($3::int - $4::int) * interval '1 second'
         AND expire < (sess->>'absolute_expires_at')::timestamptz`,
      [sidHash, userId, idle, throttle],
    );
  }

  async cleanup(retention: number) {
    const sessions = await this.db.query(
      `WITH batch AS (
         SELECT sid FROM codesync.sessions WHERE expire <= statement_timestamp()
         ORDER BY expire LIMIT 250 FOR UPDATE SKIP LOCKED
       ) DELETE FROM codesync.sessions s USING batch WHERE s.sid = batch.sid`,
    );
    const tokens = await this.db.query(
      `WITH batch AS (
         SELECT id FROM codesync.auth_tokens WHERE expires_at <= statement_timestamp() - $1 * interval '1 second'
         ORDER BY expires_at LIMIT 250 FOR UPDATE SKIP LOCKED
       ) DELETE FROM codesync.auth_tokens t USING batch WHERE t.id = batch.id`,
      [retention],
    );
    return { sessions: sessions.rowCount ?? 0, tokens: tokens.rowCount ?? 0 };
  }
}

export class AuthRepository extends AuthQueries {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    super(pool);
    this.pool = pool;
  }
  atomic<T>(callback: (tx: AuthQueries) => Promise<T>) {
    return transaction(this.pool, (client) =>
      callback(new AuthQueries(client)),
    );
  }
}

export type AuthTransaction = AuthQueries;

export const authTransaction = (client: PoolClient): AuthTransaction =>
  new AuthQueries(client);
