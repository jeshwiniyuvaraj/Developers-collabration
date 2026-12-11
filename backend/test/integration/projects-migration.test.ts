import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { assertRuntimeDatabase } from "../../src/app.ts";
import { migrate } from "../../src/database/migrate.ts";
import { createPool } from "../../src/database/pool.ts";
import { testDatabase } from "./support.ts";

test("M03-D01/D05: populated 003 upgrade, runtime privileges, scoped integrity and query plans", async () => {
  const db = await testDatabase();
  const runtime = createPool({
    DATABASE_URL: db.url,
    DATABASE_TLS: false,
    DATABASE_POOL_MAX: 2,
  });
  const user = randomUUID();
  const foreign = randomUUID();
  const space = randomUUID();
  const other = randomUUID();
  const project = randomUUID();
  try {
    await db.ownerPool.query(`CREATE SCHEMA codesync_migrations;
      CREATE TABLE codesync_migrations.applied
      (filename text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    for (const filename of [
      "001_identity.sql",
      "002_runtime_access.sql",
      "003_workspaces.sql",
    ]) {
      const sql = (
        await readFile(
          new URL(`../../../database/migrations/${filename}`, import.meta.url),
          "utf8",
        )
      ).replaceAll("\r\n", "\n");
      await db.ownerPool.query(sql);
      await db.ownerPool.query(
        "INSERT INTO codesync_migrations.applied(filename,checksum) VALUES ($1,$2)",
        [filename, createHash("sha256").update(sql).digest("hex")],
      );
    }
    await db.admin.query(
      `INSERT INTO codesync.users(id,email,password_hash,verified_at)
       VALUES ($1,'prior@example.test','synthetic',now()),($2,'foreign@example.test','synthetic',now())`,
      [user, foreign],
    );
    await db.admin.query(
      "INSERT INTO codesync.profiles(user_id,display_name) VALUES ($1,'Prior user'),($2,'Foreign user')",
      [user, foreign],
    );
    await runtime.query(
      `INSERT INTO codesync.workspaces(id,name,name_key,slug,created_by)
       VALUES ($1,'Prior workspace','prior workspace','prior-workspace',$2),
              ($3,'Foreign workspace','foreign workspace','foreign-workspace',$4)`,
      [space, user, other, foreign],
    );
    await runtime.query(
      "INSERT INTO codesync.workspace_members(workspace_id,user_id,role) VALUES ($1,$2,'owner'),($3,$4,'owner')",
      [space, user, other, foreign],
    );

    await migrate(db.ownerPool);
    await migrate(db.ownerPool);
    await assertRuntimeDatabase(runtime);
    const prior = await runtime.query(
      `SELECT w.name,p.display_name,m.role FROM codesync.workspace_members m
      JOIN codesync.workspaces w ON w.id=m.workspace_id JOIN codesync.profiles p ON p.user_id=m.user_id
      WHERE m.workspace_id=$1`,
      [space],
    );
    expect(prior.rows).toEqual([
      { name: "Prior workspace", display_name: "Prior user", role: "owner" },
    ]);
    await runtime.query(
      "INSERT INTO codesync.projects(id,workspace_id,name,name_key) VALUES ($1,$2,'Approved project','approved project')",
      [project, space],
    );
    const add =
      "INSERT INTO codesync.project_members(workspace_id,project_id,user_id,role) VALUES ($1,$2,$3,$4)";
    await runtime.query(add, [space, project, user, "lead"]);
    await expect(
      runtime.query(add, [space, project, user, "member"]),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      runtime.query(add, [other, project, foreign, "member"]),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      runtime.query(add, [space, project, foreign, "member"]),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      runtime.query(add, [space, project, user, "owner"]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      runtime.query(
        "UPDATE codesync.projects SET status='retired' WHERE id=$1",
        [project],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      runtime.query(
        "UPDATE codesync.projects SET deadline=DATE '10000-01-01' WHERE id=$1",
        [project],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      runtime.query("UPDATE codesync.projects SET name=NULL WHERE id=$1", [
        project,
      ]),
    ).rejects.toMatchObject({ code: "23502" });
    const addMilestone =
      "INSERT INTO codesync.milestones(id,project_id,title,due_date) VALUES ($1,$2,'First milestone',$3)";
    await expect(
      runtime.query(addMilestone, [randomUUID(), randomUUID(), "2026-12-31"]),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      runtime.query(addMilestone, [randomUUID(), project, null]),
    ).rejects.toMatchObject({ code: "23502" });
    await runtime.query(addMilestone, [randomUUID(), project, "9999-12-31"]);
    await expect(
      db.ownerPool.query("DELETE FROM codesync.workspaces WHERE id=$1", [
        space,
      ]),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      db.ownerPool.query("DELETE FROM codesync.projects WHERE id=$1", [
        project,
      ]),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      runtime.query(
        "DELETE FROM codesync.workspace_members WHERE workspace_id=$1 AND user_id=$2",
        [space, user],
      ),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      runtime.query("DELETE FROM codesync.projects WHERE id=$1", [project]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      runtime.query("DELETE FROM codesync.milestones WHERE project_id=$1", [
        project,
      ]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      runtime.query(
        "UPDATE codesync.projects SET workspace_id=$1 WHERE id=$2",
        [other, project],
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      runtime.query("CREATE TABLE codesync.forbidden (id int)"),
    ).rejects.toMatchObject({ code: "42501" });
    await db.ownerPool.query(
      `INSERT INTO codesync.projects(id,workspace_id,name,name_key,deadline,created_at,updated_at)
       SELECT gen_random_uuid(), CASE WHEN n%3=0 THEN $1::uuid ELSE $2::uuid END,
         'Fixture '||n,'fixture '||n,DATE '2026-01-01'+n%90,
         now()-n*interval '1 minute',now()
       FROM generate_series(1,6000) n`,
      [space, other],
    );
    await db.ownerPool.query(
      `INSERT INTO codesync.project_members(workspace_id,project_id,user_id,role)
       SELECT workspace_id,id,CASE WHEN workspace_id=$1 THEN $2::uuid ELSE $3::uuid END,'lead'
       FROM codesync.projects WHERE id<>$4`,
      [space, user, foreign, project],
    );
    await db.ownerPool.query(
      `INSERT INTO codesync.milestones(id,project_id,title,due_date)
       SELECT gen_random_uuid(),$1,'Milestone '||n,DATE '2026-01-01'+n%90 FROM generate_series(1,3000) n`,
      [project],
    );
    await db.ownerPool.query(
      "ANALYZE codesync.projects; ANALYZE codesync.project_members; ANALYZE codesync.milestones",
    );
    for (const [sql, params, index] of [
      [
        "SELECT id FROM codesync.projects WHERE workspace_id=$1 AND deadline >= DATE '2026-03-01' ORDER BY created_at DESC,id DESC LIMIT 25",
        [space],
        "projects_workspace_page_idx",
      ],
      [
        "SELECT user_id FROM codesync.project_members WHERE project_id=$1 ORDER BY user_id LIMIT 25",
        [project],
        "project_members_pkey",
      ],
      [
        "SELECT id FROM codesync.milestones WHERE project_id=$1 ORDER BY due_date,id LIMIT 25",
        [project],
        "milestones_project_page_idx",
      ],
    ] as const) {
      const plan = await runtime.query(
        "EXPLAIN (ANALYZE, FORMAT JSON) " + sql,
        [...params],
      );
      expect(JSON.stringify(plan.rows)).toContain(index);
    }
    const before = await runtime.query(
      "SELECT count(*)::int AS count FROM codesync.projects WHERE workspace_id=$1",
      [space],
    );
    expect(before.rows[0].count).toBe(2001);
  } finally {
    await runtime.end();
    await db.close();
  }
}, 20000);
