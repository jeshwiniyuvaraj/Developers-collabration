import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  randomUUID,
} from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { transaction } from "../../database/pool.ts";
import type { GitHubClient } from "../../integrations/github/github.client.ts";
import {
  HttpError,
  unauthenticated,
  unavailable,
} from "../../middleware/errors.ts";
import { opaqueSecret, sessionKey, tokenDigest } from "./auth.crypto.ts";
import { authTransaction } from "./auth.repository.ts";
import type { Sessions } from "./session.service.ts";

export const linkStatePrefix = "review_";
export const reauthorize = () =>
  new HttpError(
    409,
    "GITHUB_REAUTHORIZATION_REQUIRED",
    "Connect or reauthorize your GitHub account to continue.",
  );
type IdentityActor = { sessionId: string; principal: { userId: string } };
type Link = {
  github_user_id: string;
  generation: string;
  credential: Buffer;
  expires_at: Date;
};

export class GitHubIdentity {
  private readonly key: Buffer;
  private readonly pool: Pool;
  private readonly sessions: Sessions;
  private readonly github: GitHubClient | undefined;
  constructor(
    pool: Pool,
    sessions: Sessions,
    secret: string,
    github?: GitHubClient,
  ) {
    this.pool = pool;
    this.sessions = sessions;
    this.github = github;
    this.key = createHmac("sha256", Buffer.from(secret, "base64url"))
      .update("github-review-credential-v1")
      .digest();
  }

  private async verify(client: PoolClient, actor: IdentityActor) {
    await client.query(
      "SELECT sid FROM codesync.sessions WHERE sid=$1 FOR UPDATE",
      [sessionKey(actor.sessionId)],
    );
    const session = await this.sessions.find(
      actor.sessionId,
      authTransaction(client),
    );
    if (
      !session?.principal?.verified ||
      session.principal.userId !== actor.principal.userId
    )
      throw unauthenticated();
    return session;
  }

  async start(actor: IdentityActor) {
    const github = this.github;
    if (!github) throw unavailable("GitHub is unavailable.");
    const state = linkStatePrefix + opaqueSecret();
    const verifier = opaqueSecret();
    await transaction(this.pool, async (client) => {
      const session = await this.verify(client, actor);
      const key = sessionKey(actor.sessionId);
      const user = actor.principal.userId;
      await client.query(
        "SELECT id FROM codesync.users WHERE id=$1 FOR UPDATE",
        [user],
      );
      await client.query(
        "DELETE FROM codesync.github_user_link_states WHERE user_id=$1",
        [user],
      );
      await client.query(
        `INSERT INTO codesync.github_user_link_states(digest,session_key,user_id,verifier,expires_at) VALUES
        ($1,$2,$3,$4,LEAST($5,statement_timestamp()+interval '10 minutes'))`,
        [tokenDigest(state), key, user, verifier, session.expires],
      );
    });
    return github.authorizeUrl(
      state,
      tokenDigest(verifier).toString("base64url"),
    );
  }

  async finish(actor: IdentityActor, state: string, code?: string) {
    const github = this.github;
    if (!github) throw unavailable();
    const claimed = await transaction(this.pool, async (client) => {
      await this.verify(client, actor);
      return (
        await client.query<{ verifier: string }>(
          `UPDATE codesync.github_user_link_states SET consumed_at=statement_timestamp()
        WHERE digest=$1 AND session_key=$2 AND expires_at>statement_timestamp() AND consumed_at IS NULL RETURNING verifier`,
          [tokenDigest(state), sessionKey(actor.sessionId)],
        )
      ).rows[0];
    });
    if (!claimed || !code) throw reauthorize();
    const grant = await github.reviewGrant(code, claimed.verifier);
    const userId = actor.principal.userId;
    const generation = randomUUID();
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, nonce);
    cipher.setAAD(this.binding(userId, grant.actor, generation));
    const content = Buffer.concat([
      cipher.update(grant.token, "utf8"),
      cipher.final(),
    ]);
    try {
      await transaction(this.pool, async (client) => {
        await this.verify(client, actor);
        await client.query(
          "SELECT id FROM codesync.users WHERE id=$1 FOR UPDATE",
          [userId],
        );
        const pending = await client.query(
          `DELETE FROM codesync.github_user_link_states WHERE digest=$1 AND session_key=$2
          AND consumed_at IS NOT NULL AND expires_at>statement_timestamp()`,
          [tokenDigest(state), sessionKey(actor.sessionId)],
        );
        if (!pending.rowCount) throw reauthorize();
        const result = await client.query(
          `INSERT INTO codesync.github_user_links VALUES ($1,$2,$3,$4,$5)
          ON CONFLICT (user_id) DO UPDATE SET credential=EXCLUDED.credential,
            expires_at=EXCLUDED.expires_at,generation=EXCLUDED.generation
          WHERE github_user_links.github_user_id=EXCLUDED.github_user_id`,
          [
            userId,
            grant.actor,
            Buffer.concat([nonce, cipher.getAuthTag(), content]),
            grant.expires,
            generation,
          ],
        );
        if (!result.rowCount) throw reauthorize();
      });
    } catch (error) {
      if (
        typeof error === "object" &&
        error &&
        "code" in error &&
        error.code === "23505"
      )
        throw reauthorize();
      throw error;
    }
  }

  private binding(user: string, github: string, generation: string) {
    return Buffer.from(JSON.stringify([user, github, generation]));
  }

  async status(user: string) {
    const row = (
      await this.pool.query<Pick<Link, "github_user_id" | "expires_at">>(
        "SELECT github_user_id,expires_at FROM codesync.github_user_links WHERE user_id=$1",
        [user],
      )
    ).rows[0];
    return {
      github_user_id: row?.github_user_id ?? null,
      expires_at: row?.expires_at ?? null,
    };
  }

  async capability(user: string) {
    const row = (
      await this.pool.query<Link>(
        "SELECT * FROM codesync.github_user_links WHERE user_id=$1 AND expires_at>statement_timestamp()+interval '10 seconds'",
        [user],
      )
    ).rows[0];
    if (!row) throw reauthorize();
    try {
      const decipher = createDecipheriv(
        "aes-256-gcm",
        this.key,
        row.credential.subarray(0, 12),
      );
      decipher.setAuthTag(row.credential.subarray(12, 28));
      decipher.setAAD(this.binding(user, row.github_user_id, row.generation));
      const token = Buffer.concat([
        decipher.update(row.credential.subarray(28)),
        decipher.final(),
      ]).toString("utf8");
      return { token, actor: row.github_user_id, generation: row.generation };
    } catch {
      throw reauthorize();
    }
  }

  async unlink(actor: IdentityActor) {
    await transaction(this.pool, async (client) => {
      await this.verify(client, actor);
      await client.query(
        "SELECT id FROM codesync.users WHERE id=$1 FOR UPDATE",
        [actor.principal.userId],
      );
      await client.query(
        "DELETE FROM codesync.github_user_link_states WHERE user_id=$1",
        [actor.principal.userId],
      );
      await client.query(
        "DELETE FROM codesync.github_user_links WHERE user_id=$1",
        [actor.principal.userId],
      );
    });
  }

  async cleanup() {
    await this.pool.query(
      "DELETE FROM codesync.github_user_link_states WHERE expires_at <= statement_timestamp()",
    );
  }

  async invalidate(user: string, generation: string) {
    await this.pool.query(
      `UPDATE codesync.github_user_links
      SET expires_at=LEAST(expires_at,statement_timestamp()),generation=$3
      WHERE user_id=$1 AND generation=$2`,
      [user, generation, randomUUID()],
    );
  }
}
