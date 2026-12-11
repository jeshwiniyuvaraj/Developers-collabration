import { createHash, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { expect, test } from "vitest";
import { assertRuntimeDatabase } from "../../src/app.ts";
import { migrate } from "../../src/database/migrate.ts";
import { createPool } from "../../src/database/pool.ts";
import { testDatabase } from "./support.ts";

test("migration 007 preserves populated Module 05 data and limits runtime grants", async () => {
  const db = await testDatabase();
  const runtime = createPool({
    DATABASE_URL: db.url,
    DATABASE_TLS: false,
    DATABASE_POOL_MAX: 2,
  });
  const source = new URL("../../../database/migrations/", import.meta.url);
  const user = randomUUID(),
    workspace = randomUUID(),
    project = randomUUID(),
    install = randomUUID(),
    repository = randomUUID(),
    pr = randomUUID();
  try {
    await db.ownerPool.query(`CREATE SCHEMA codesync_migrations;
      CREATE TABLE codesync_migrations.applied (filename text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())`);
    for (const filename of (await readdir(source))
      .filter((name) => /^00[1-6]_.+\.sql$/.test(name))
      .sort()) {
      const sql = (
        await readFile(new URL(filename, source), "utf8")
      ).replaceAll("\r\n", "\n");
      await db.ownerPool.query(sql);
      await db.ownerPool.query(
        "INSERT INTO codesync_migrations.applied(filename,checksum) VALUES ($1,$2)",
        [filename, createHash("sha256").update(sql).digest("hex")],
      );
    }
    await runtime.query(
      "INSERT INTO codesync.users(id,email,password_hash) VALUES ($1,'upgrade-review@example.test','synthetic hash')",
      [user],
    );
    await runtime.query(
      "INSERT INTO codesync.workspaces(id,name,name_key,slug,created_by) VALUES ($1,'Migration workspace','migration workspace','migration-workspace',$2)",
      [workspace, user],
    );
    await runtime.query(
      "INSERT INTO codesync.projects(id,workspace_id,name,name_key) VALUES ($1,$2,'Migration project','migration project')",
      [project, workspace],
    );
    await runtime.query(
      "INSERT INTO codesync.github_installations(id,workspace_id,github_installation_id,github_app_id,account_github_id,account_login) VALUES ($1,$2,1,2,3,'upgrade-fixture')",
      [install, workspace],
    );
    await runtime.query(
      "INSERT INTO codesync.repositories(id,workspace_id,project_id,installation_id,github_repo_id,full_name,visibility) VALUES ($1,$2,$3,$4,4,'upgrade-fixture/sample','private')",
      [repository, workspace, project, install],
    );
    await runtime.query(
      `INSERT INTO codesync.pull_requests(id,repository_id,github_pr_id,number,title,state,head_ref,base_ref,head_sha,base_sha,provider_created_at,provider_updated_at)
      VALUES ($1,$2,5,1,'Before review migration','open','topic','main',repeat('a',40),repeat('b',40),now(),now())`,
      [pr, repository],
    );
    await migrate(db.ownerPool);
    await migrate(db.ownerPool);
    await assertRuntimeDatabase(runtime);
    expect(
      (
        await runtime.query(
          "SELECT id,title FROM codesync.pull_requests WHERE repository_id=$1",
          [repository],
        )
      ).rows,
    ).toEqual([{ id: pr, title: "Before review migration" }]);
    await expect(
      runtime.query(
        "ALTER TABLE codesync.review_events ADD COLUMN forbidden text",
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      runtime.query(
        `INSERT INTO codesync.review_events(id,pull_request_id,github_review_id,reviewer_github_id,state,submitted_at)
      VALUES ($1,$2,9007199254740999,8,'PENDING',now())`,
        [randomUUID(), pr],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await runtime.query(
      `INSERT INTO codesync.review_events(id,pull_request_id,github_review_id,reviewer_github_id,state,submitted_at)
      VALUES ($1,$2,9007199254740999,8,'APPROVED',now())`,
      [randomUUID(), pr],
    );
    expect(
      (
        await runtime.query(
          "SELECT github_review_id FROM codesync.review_events",
        )
      ).rows,
    ).toEqual([{ github_review_id: "9007199254740999" }]);
    await runtime.query(
      `INSERT INTO codesync.pull_requests
      (id,repository_id,github_pr_id,number,title,state,head_ref,base_ref,head_sha,base_sha,provider_created_at,provider_updated_at)
      SELECT id,$1,500+n,500+n,'Synthetic plan fixture','open','topic','main',repeat('a',40),repeat('b',40),now(),now()
      FROM unnest($2::uuid[]) WITH ORDINALITY AS rows(id,n)`,
      [repository, Array.from({ length: 500 }, () => randomUUID())],
    );
    await runtime.query(
      `INSERT INTO codesync.review_events
        (id,pull_request_id,github_review_id,reviewer_github_id,state,submitted_at)
      SELECT ids.id,p.id,10000+p.number*10+mod(ids.n,5),10,'COMMENTED',now()-ids.n*interval '1 second'
      FROM unnest($2::uuid[]) WITH ORDINALITY AS ids(id,n)
      JOIN codesync.pull_requests p ON p.repository_id=$1 AND p.number=501+((ids.n-1)/5)`,
      [repository, Array.from({ length: 2500 }, () => randomUUID())],
    );
    await db.admin.query("ANALYZE codesync.review_events");
    const plan = await runtime.query<{ "QUERY PLAN": string }>(
      `EXPLAIN (ANALYZE, BUFFERS)
      SELECT id FROM codesync.review_events WHERE pull_request_id=$1
      ORDER BY submitted_at DESC,github_review_id DESC LIMIT 26`,
      [pr],
    );
    expect(plan.rows.map((row) => row["QUERY PLAN"]).join("\n")).toContain(
      "review_events_history_idx",
    );
    await expect(
      runtime.query("DELETE FROM codesync.review_events"),
    ).rejects.toMatchObject({ code: "42501" });
  } finally {
    await runtime.end();
    await db.close();
  }
}, 15000);
