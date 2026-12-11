import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { assertRuntimeDatabase } from "../../src/app.ts";
import { migrate } from "../../src/database/migrate.ts";
import { createPool } from "../../src/database/pool.ts";
import { testDatabase } from "./support.ts";

test("migration 003 upgrades a populated Module 01 schema and supplies scoped indexes and grants", async () => {
  const db = await testDatabase();
  const runtime = createPool({
    DATABASE_URL: db.url,
    DATABASE_TLS: false,
    DATABASE_POOL_MAX: 2,
  });
  const user = randomUUID();
  const workspace = randomUUID();
  try {
    await db.ownerPool.query(
      `CREATE SCHEMA codesync_migrations;
       CREATE TABLE codesync_migrations.applied (
         filename text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    for (const filename of ["001_identity.sql", "002_runtime_access.sql"]) {
      const sql = (
        await readFile(
          new URL(`../../../database/migrations/${filename}`, import.meta.url),
          "utf8",
        )
      ).replaceAll("\r\n", "\n");
      await db.ownerPool.query(sql);
      await db.ownerPool.query(
        "INSERT INTO codesync_migrations.applied (filename, checksum) VALUES ($1, $2)",
        [filename, createHash("sha256").update(sql).digest("hex")],
      );
    }
    await runtime.query(
      "INSERT INTO codesync.users (id, email, password_hash) VALUES ($1, $2, $3)",
      [user, "migration@example.test", "synthetic prior hash"],
    );
    await runtime.query(
      "INSERT INTO codesync.profiles (user_id, display_name) VALUES ($1, $2)",
      [user, "Prior profile"],
    );
    await migrate(db.ownerPool);
    await migrate(db.ownerPool);
    await assertRuntimeDatabase(runtime);
    const prior = await runtime.query(
      `SELECT email, display_name FROM codesync.users u
      JOIN codesync.profiles p ON p.user_id = u.id WHERE u.id = $1`,
      [user],
    );
    expect(prior.rows).toEqual([
      { email: "migration@example.test", display_name: "Prior profile" },
    ]);

    await runtime.query(
      `INSERT INTO codesync.workspaces (id, name, name_key, slug, created_by)
      VALUES ($1, 'Upgrade verification', 'upgrade verification', 'upgrade-verification', $2)`,
      [workspace, user],
    );
    await runtime.query(
      "INSERT INTO codesync.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
      [workspace, user],
    );
    await expect(
      runtime.query(
        "UPDATE codesync.workspaces SET created_by = $1 WHERE id = $2",
        [user, workspace],
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      runtime.query("DELETE FROM codesync.workspaces WHERE id = $1", [
        workspace,
      ]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      runtime.query(
        "INSERT INTO codesync.workspace_members (workspace_id,user_id,role) VALUES ($1,$2,'invalid')",
        [workspace, user],
      ),
    ).rejects.toMatchObject({ code: "23514" });

    await runtime.query(
      `INSERT INTO codesync.teams (id, workspace_id, name, name_key)
      SELECT gen_random_uuid(), $1, 'Team ' || n, 'team ' || n FROM generate_series(1,5000) n`,
      [workspace],
    );
    await runtime.query(
      `INSERT INTO codesync.workspaces (id, name, name_key, slug, created_by)
       SELECT gen_random_uuid(), 'Fixture ' || n, 'fixture ' || n, 'plan-fixture-' || n, $1
       FROM generate_series(1,9) n`,
      [user],
    );
    await runtime.query(
      `INSERT INTO codesync.workspace_activity (id, workspace_id, actor_id, type)
       SELECT gen_random_uuid(), w.id, $1, 'team_created'
       FROM codesync.workspaces w CROSS JOIN generate_series(1,500)`,
      [user],
    );
    await runtime.query(
      `INSERT INTO codesync.invitations (id, workspace_id, email, role, invited_by, token_hash, expires_at)
      SELECT gen_random_uuid(), $1, 'invite' || n || '@example.test', 'member', $2,
        decode(md5(n::text) || md5('invite' || n), 'hex'), now() + interval '3 days'
      FROM generate_series(1,5000) n`,
      [workspace, user],
    );
    await db.ownerPool.query(
      "ANALYZE codesync.teams, codesync.workspace_activity, codesync.invitations",
    );
    const plans = [
      [
        "team_name_unique",
        `SELECT id FROM codesync.teams WHERE workspace_id = $1 ORDER BY name_key, id LIMIT 26`,
      ],
      [
        "workspace_activity_page_idx",
        `SELECT id FROM codesync.workspace_activity WHERE workspace_id = $1 AND
        occurred_at >= statement_timestamp() - make_interval(days => 90) ORDER BY occurred_at DESC, id DESC LIMIT 26`,
      ],
      [
        "invitations_pending_order_idx",
        `SELECT id FROM codesync.invitations WHERE workspace_id = $1 AND
        status = 'pending' AND expires_at > statement_timestamp() ORDER BY issued_at DESC, id DESC LIMIT 26`,
      ],
    ] as const;
    for (const [index, query] of plans) {
      const plan = await runtime.query(
        `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query}`,
        [workspace],
      );
      expect(JSON.stringify(plan.rows)).toContain(index);
    }
  } finally {
    await runtime.end();
    await db.close();
  }
}, 20000);
