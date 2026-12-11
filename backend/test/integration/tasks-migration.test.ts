import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { assertRuntimeDatabase } from "../../src/app.ts";
import { migrate } from "../../src/database/migrate.ts";
import { createPool } from "../../src/database/pool.ts";
import { testDatabase } from "./support.ts";

test("Module 04 upgrades populated 004, reapplies checksums and enforces scoped constraints and runtime grants", async () => {
  const db = await testDatabase();
  const runtime = createPool({
    DATABASE_URL: db.url,
    DATABASE_TLS: false,
    DATABASE_POOL_MAX: 2,
  });
  const owner = randomUUID(),
    workspace = randomUUID(),
    project = randomUUID(),
    other = randomUUID();
  const sprint = randomUUID(),
    another = randomUUID(),
    task = randomUUID(),
    event = randomUUID();
  try {
    await db.ownerPool.query(`CREATE SCHEMA codesync_migrations;
      CREATE TABLE codesync_migrations.applied
      (filename text PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())`);
    for (const filename of [
      "001_identity.sql",
      "002_runtime_access.sql",
      "003_workspaces.sql",
      "004_projects.sql",
    ]) {
      const source = await readFile(
        new URL(`../../../database/migrations/${filename}`, import.meta.url),
        "utf8",
      );
      const sql = source.replaceAll("\r\n", "\n");
      await db.ownerPool.query(sql);
      await db.ownerPool.query(
        "INSERT INTO codesync_migrations.applied(filename,checksum) VALUES ($1,$2)",
        [filename, createHash("sha256").update(sql).digest("hex")],
      );
    }
    await db.ownerPool.query(
      "INSERT INTO codesync.users(id,email,password_hash,verified_at) VALUES ($1,'upgrade@example.test','synthetic',now())",
      [owner],
    );
    await runtime.query(
      "INSERT INTO codesync.workspaces(id,name,name_key,slug,created_by) VALUES ($1,'Task upgrade','task upgrade','task-upgrade',$2)",
      [workspace, owner],
    );
    await runtime.query(
      "INSERT INTO codesync.workspace_members(workspace_id,user_id,role) VALUES ($1,$2,'owner')",
      [workspace, owner],
    );
    await runtime.query(
      "INSERT INTO codesync.projects(id,workspace_id,name,name_key) VALUES ($1,$3,'Prior project','prior project'),($2,$3,'Other project','other project')",
      [project, other, workspace],
    );
    await runtime.query(
      "INSERT INTO codesync.project_members(project_id,workspace_id,user_id,role) VALUES ($1,$2,$3,'lead')",
      [project, workspace, owner],
    );
    await expect(assertRuntimeDatabase(runtime)).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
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
    expect((await runtime.query("SELECT id FROM codesync.tasks")).rows).toEqual(
      [],
    );

    const insertSprint = `INSERT INTO codesync.sprints(id,project_id,created_by,name,start_date,end_date,status)
      VALUES ($1,$2,$3,'Planned increment','0001-01-01','9999-12-31',$4)`;
    await runtime.query(insertSprint, [sprint, project, owner, "active"]);
    await expect(
      runtime.query(insertSprint, [another, project, owner, "active"]),
    ).rejects.toMatchObject({
      code: "23505",
      constraint: "sprints_one_active_idx",
    });
    await expect(
      runtime.query(insertSprint, [another, project, owner, "closed"]),
    ).rejects.toMatchObject({ code: "23514" });
    await runtime.query(insertSprint, [another, other, owner, "active"]);

    const insert = `INSERT INTO codesync.tasks(id,project_id,sprint_id,assignee_id,created_by,title,title_key,position)
      VALUES ($1,$2,$3,$4,$5,'Prior task','prior task',$6)`;
    await runtime.query(insert, [task, project, sprint, owner, owner, 1024]);
    await expect(
      runtime.query(insert, [
        randomUUID(),
        project,
        another,
        owner,
        owner,
        1025,
      ]),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      runtime.query(insert, [randomUUID(), other, null, owner, owner, 1025]),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      runtime.query(insert, [
        randomUUID(),
        project,
        sprint,
        owner,
        owner,
        1024,
      ]),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      runtime.query(insert, [randomUUID(), project, sprint, owner, owner, 0]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      runtime.query(insert, [
        randomUUID(),
        project,
        sprint,
        owner,
        owner,
        null,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      runtime.query(
        "UPDATE codesync.tasks SET deleted_at=now(),position=NULL WHERE id=$1",
        [task],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      runtime.query(
        "DELETE FROM codesync.project_members WHERE project_id=$1 AND user_id=$2",
        [project, owner],
      ),
    ).rejects.toMatchObject({ code: "23503" });

    const transition = `INSERT INTO codesync.task_events(id,project_id,task_id,actor_id,old_status,new_status,task_version)
      VALUES ($1,$2,$3,$4,'todo',$5,$6)`;
    await runtime.query(transition, [event, project, task, owner, "done", 2]);
    await expect(
      runtime.query(transition, [
        randomUUID(),
        project,
        task,
        owner,
        "done",
        2,
      ]),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      runtime.query(transition, [
        randomUUID(),
        project,
        task,
        owner,
        "todo",
        3,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      runtime.query(transition, [randomUUID(), other, task, owner, "done", 3]),
    ).rejects.toMatchObject({ code: "23503" });
    await runtime.query(
      `UPDATE codesync.tasks SET position=NULL,assignee_id=NULL,deleted_at=now(),updated_at=now(),version=version+1 WHERE id=$1`,
      [task],
    );
    await runtime.query(insert, [
      randomUUID(),
      project,
      sprint,
      owner,
      owner,
      1024,
    ]);
    for (const sql of [
      "DELETE FROM codesync.tasks WHERE false",
      "DELETE FROM codesync.sprints WHERE false",
      "TRUNCATE codesync.task_events",
      "UPDATE codesync.task_events SET new_status='done' WHERE false",
      "UPDATE codesync.tasks SET project_id=project_id WHERE false",
      "UPDATE codesync.sprints SET created_by=created_by WHERE false",
    ])
      await expect(runtime.query(sql)).rejects.toMatchObject({ code: "42501" });
    await db.ownerPool.query(
      "REVOKE UPDATE (position) ON codesync.tasks FROM codesync_app",
    );
    await expect(assertRuntimeDatabase(runtime)).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
  } finally {
    await runtime.end();
    await db.close();
  }
});

test("representative board and completion scans use their scoped indexes", async () => {
  const db = await testDatabase();
  const actor = randomUUID(),
    workspace = randomUUID(),
    project = randomUUID();
  try {
    await migrate(db.ownerPool);
    await db.ownerPool.query(
      "INSERT INTO codesync.users(id,email,password_hash) VALUES ($1,'plan@example.test','synthetic')",
      [actor],
    );
    await db.ownerPool.query(
      "INSERT INTO codesync.workspaces(id,name,name_key,slug,created_by) VALUES ($1,'Plan workspace','plan workspace','plan-workspace',$2)",
      [workspace, actor],
    );
    await db.ownerPool.query(
      "INSERT INTO codesync.projects(id,workspace_id,name,name_key) VALUES ($1,$2,'Plan project','plan project')",
      [project, workspace],
    );
    await db.ownerPool.query(
      `INSERT INTO codesync.tasks(id,project_id,created_by,title,title_key,status,position)
      SELECT gen_random_uuid(),$1,$2,'Plan task','plan task',CASE WHEN i%2=0 THEN 'todo' ELSE 'done' END,i*1024
      FROM generate_series(1,5000) i`,
      [project, actor],
    );
    await db.ownerPool.query(
      `INSERT INTO codesync.task_events(id,task_id,project_id,actor_id,old_status,new_status,task_version)
      SELECT gen_random_uuid(),id,project_id,$2,'todo','done',2 FROM codesync.tasks WHERE project_id=$1 AND status='done'`,
      [project, actor],
    );
    await db.ownerPool.query(
      "ANALYZE codesync.tasks; ANALYZE codesync.task_events",
    );
    const plan = await db.ownerPool.query<{ "QUERY PLAN": string }>(
      `EXPLAIN (ANALYZE, BUFFERS)
      SELECT id,position FROM codesync.tasks WHERE project_id=$1 AND order_scope='backlog' AND status='todo'
        AND deleted_at IS NULL AND position>1024 ORDER BY position,id LIMIT 25`,
      [project],
    );
    expect(plan.rows.map((row) => row["QUERY PLAN"]).join("\n")).toContain(
      "tasks_live_position_key",
    );
    const complete = await db.ownerPool.query<{ "QUERY PLAN": string }>(
      `EXPLAIN (ANALYZE, BUFFERS)
      SELECT task_id FROM codesync.task_events WHERE project_id=$1 AND new_status='done'
        AND created_at>=now()-interval '1 minute' AND created_at<now() ORDER BY created_at LIMIT 25`,
      [project],
    );
    expect(complete.rows.map((row) => row["QUERY PLAN"]).join("\n")).toContain(
      "task_events_completion_idx",
    );
  } finally {
    await db.close();
  }
});
