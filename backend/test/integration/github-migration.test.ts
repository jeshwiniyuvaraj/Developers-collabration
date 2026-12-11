import { createHash, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { expect, test } from "vitest";
import { assertRuntimeDatabase } from "../../src/app.ts";
import { migrate } from "../../src/database/migrate.ts";
import { createPool } from "../../src/database/pool.ts";
import { testDatabase } from "./support.ts";

test("migration 006 upgrades populated 005 and restricts cross-workspace links and runtime deletion", async () => {
  const db = await testDatabase();
  const runtime = createPool({
    DATABASE_URL: db.url,
    DATABASE_TLS: false,
    DATABASE_POOL_MAX: 2,
  });
  const source = new URL("../../../database/migrations/", import.meta.url);
  const user = randomUUID();
  const workspace = randomUUID();
  const differentWorkspace = randomUUID();
  const project = randomUUID();
  const installation = randomUUID();
  try {
    await db.ownerPool.query(`CREATE SCHEMA codesync_migrations;
      CREATE TABLE codesync_migrations.applied (
        filename text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    for (const filename of (await readdir(source))
      .filter((name) => /^00[1-5]_.*\.sql$/.test(name))
      .sort()) {
      const sql = (
        await readFile(new URL(filename, source), "utf8")
      ).replaceAll("\r\n", "\n");
      await db.ownerPool.query(sql);
      await db.ownerPool.query(
        "INSERT INTO codesync_migrations.applied(filename, checksum) VALUES ($1, $2)",
        [filename, createHash("sha256").update(sql).digest("hex")],
      );
    }
    await db.ownerPool.query(
      `INSERT INTO codesync.users (id,email,password_hash) VALUES ($1,'migration05@example.test','synthetic hash')`,
      [user],
    );
    await db.ownerPool.query(
      `INSERT INTO codesync.workspaces (id,name,name_key,slug,created_by)
      VALUES ($1,'Primary','primary','primary',$3),($2,'Secondary','secondary','secondary',$3)`,
      [workspace, differentWorkspace, user],
    );
    await db.ownerPool.query(
      `INSERT INTO codesync.projects (id,workspace_id,name,name_key) VALUES ($1,$2,'Prior project','prior project')`,
      [project, workspace],
    );

    await migrate(db.ownerPool);
    await migrate(db.ownerPool);
    await assertRuntimeDatabase(runtime);
    expect(
      (
        await runtime.query("SELECT name FROM codesync.projects WHERE id=$1", [
          project,
        ])
      ).rows,
    ).toEqual([{ name: "Prior project" }]);
    await runtime.query(
      `INSERT INTO codesync.github_installations (id,workspace_id,github_installation_id,github_app_id,account_github_id,account_login)
      VALUES ($1,$2,400,300,200,'test-owner')`,
      [installation, differentWorkspace],
    );
    await expect(
      runtime.query(
        `INSERT INTO codesync.repositories (id,workspace_id,project_id,installation_id,github_repo_id,full_name,visibility)
      VALUES ($1,$2,$3,$4,500,'test-owner/test-repo','private')`,
        [randomUUID(), workspace, project, installation],
      ),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      runtime.query("DELETE FROM codesync.github_installations WHERE id=$1", [
        installation,
      ]),
    ).rejects.toMatchObject({ code: "42501" });
  } finally {
    await runtime.end();
    await db.close();
  }
}, 15000);
