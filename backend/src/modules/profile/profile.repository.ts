import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { transaction } from "../../database/pool.ts";
import type { ProfilePatch } from "./profile.schema.ts";

export type Profile = {
  user_id: string;
  display_name: string;
  bio: string | null;
  avatar_url: string | null;
  github_url: string | null;
  skills: string[];
};

class ProfileQueries {
  private readonly db: Pool | PoolClient;

  constructor(db: Pool | PoolClient) {
    this.db = db;
  }

  async read(userId: string) {
    const { rows } = await this.db.query<Profile>(
      `SELECT user_id, display_name, bio, avatar_url, github_url,
        ARRAY(SELECT s.name FROM codesync.profile_skills ps JOIN codesync.skills s ON s.id = ps.skill_id
          WHERE ps.user_id = p.user_id ORDER BY s.name LIMIT 20) AS skills
       FROM codesync.profiles p WHERE user_id = $1`,
      [userId],
    );
    return rows[0];
  }

  async update(userId: string, patch: ProfilePatch) {
    const result = await this.db.query(
      `UPDATE codesync.profiles SET
        display_name = COALESCE($2, display_name),
        bio = CASE WHEN $3 THEN $4 ELSE bio END,
        avatar_url = CASE WHEN $5 THEN $6 ELSE avatar_url END,
        github_url = CASE WHEN $7 THEN $8 ELSE github_url END,
        updated_at = statement_timestamp() WHERE user_id = $1`,
      [
        userId,
        patch.display_name,
        patch.bio !== undefined,
        patch.bio,
        patch.avatar_url !== undefined,
        patch.avatar_url,
        patch.github_url !== undefined,
        patch.github_url,
      ],
    );
    return result.rowCount === 1;
  }

  async replaceSkills(userId: string, names: string[]) {
    await this.db.query(
      "DELETE FROM codesync.profile_skills WHERE user_id = $1",
      [userId],
    );
    if (names.length === 0) return;
    // Consistent lock order across overlapping skill sets.
    const ordered = [...names].sort((a, b) =>
      Buffer.compare(Buffer.from(a), Buffer.from(b)),
    );
    await this.db.query(
      `INSERT INTO codesync.skills(id, name) SELECT id, name
       FROM unnest($1::uuid[], $2::text[]) AS requested(id, name)
       ORDER BY name COLLATE "C" ON CONFLICT(name) DO NOTHING`,
      [ordered.map(() => randomUUID()), ordered],
    );
    await this.db.query(
      `INSERT INTO codesync.profile_skills(user_id, skill_id)
       SELECT $1, s.id FROM codesync.skills s WHERE s.name = ANY($2::text[])`,
      [userId, ordered],
    );
  }
}

export class ProfileRepository extends ProfileQueries {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    super(pool);
    this.pool = pool;
  }

  atomic<T>(callback: (queries: ProfileQueries) => Promise<T>) {
    return transaction(this.pool, (client) =>
      callback(new ProfileQueries(client)),
    );
  }
}
