import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import supertest from "supertest";
import type { Response, Test } from "supertest";
import { expect, test } from "vitest";
import { PasswordWork } from "../../src/modules/auth/auth.crypto.ts";
import { fixture } from "./support.ts";

function session(response: Response) {
  const cookie = response.headers["set-cookie"]?.[0]?.split(";")[0];
  const csrf: unknown = response.headers["x-csrf-token"];
  if (typeof cookie !== "string" || typeof csrf !== "string")
    throw new Error("Missing load fixture session");
  return { cookie, csrf };
}

test("close transfers 500 cards with one forced repack and preserves frozen counts", async () => {
  const system = await fixture();
  try {
    const api = supertest(system.app);
    const actor = randomUUID(),
      workspace = randomUUID(),
      project = randomUUID(),
      sprint = randomUUID();
    const password = "synthetic closure timing test password";
    const hash = await new PasswordWork(1).hash(password);
    const client = system.db.ownerPool;
    await client.query(
      "INSERT INTO codesync.users(id,email,password_hash,verified_at) VALUES ($1,'load@example.test',$2,now())",
      [actor, hash],
    );
    await client.query(
      "INSERT INTO codesync.profiles(user_id,display_name) VALUES ($1,'Load owner')",
      [actor],
    );
    await client.query(
      "INSERT INTO codesync.workspaces(id,name,name_key,slug,created_by) VALUES ($1,'Load workspace','load workspace','load-workspace',$2)",
      [workspace, actor],
    );
    await client.query(
      "INSERT INTO codesync.workspace_members(workspace_id,user_id,role) VALUES ($1,$2,'owner')",
      [workspace, actor],
    );
    await client.query(
      "INSERT INTO codesync.projects(id,workspace_id,name,name_key) VALUES ($1,$2,'Load project','load project')",
      [project, workspace],
    );
    await client.query(
      "INSERT INTO codesync.sprints(id,project_id,created_by,name,start_date,end_date,status) VALUES ($1,$2,$3,'Load sprint','2026-12-01','2026-12-30','active')",
      [sprint, project, actor],
    );
    await client.query(
      `INSERT INTO codesync.tasks(id,project_id,created_by,title,title_key,position)
      SELECT gen_random_uuid(),$1,$2,'Existing backlog','existing backlog',9007199254740991 - i
      FROM generate_series(0,499) i`,
      [project, actor],
    );
    await client.query(
      `INSERT INTO codesync.tasks(id,project_id,created_by,sprint_id,title,title_key,position,status)
      SELECT gen_random_uuid(),$1,$2,$3,format('Sprint task %s',i),format('sprint task %s',i),i*1024,
        CASE WHEN i<=500 THEN 'todo' ELSE 'done' END FROM generate_series(1,501) i`,
      [project, actor, sprint],
    );
    const anonymous = session(await api.get("/api/v1/auth/me").expect(401));
    const auth = (r: Test, credentials: ReturnType<typeof session>) =>
      r
        .set("Origin", system.origin)
        .set("Cookie", credentials.cookie)
        .set("X-CSRF-Token", credentials.csrf);
    const verified = session(
      await auth(api.post("/api/v1/auth/login"), anonymous)
        .send({ email: "load@example.test", password })
        .expect(200),
    );
    const start = performance.now();
    const response = await auth(
      api.post(`/api/v1/sprints/${sprint}/close`),
      verified,
    )
      .send({ version: 1 })
      .expect(200);
    const elapsed = performance.now() - start;
    console.info(
      `Module 04 closure of 501 tasks, including repack of 1,000 ranks: ${Math.round(elapsed)} ms end-to-end`,
    );
    expect(elapsed).toBeLessThan(1000);
    expect(response.body.data.progress).toMatchObject({
      completed_task_count: 1,
      total_eligible_task_count: 501,
      basis: "at_closure",
    });
    const order = await client.query<{ title: string; version: number }>(
      `SELECT title,version FROM codesync.tasks
      WHERE project_id=$1 AND order_scope='backlog' AND status='backlog' ORDER BY position,id`,
      [project],
    );
    expect(order.rows).toHaveLength(1000);
    expect(
      order.rows
        .slice(0, 500)
        .every(
          (task) => task.title === "Existing backlog" && task.version === 1,
        ),
    ).toBe(true);
    expect(order.rows.slice(500).map((task) => task.title)).toEqual(
      Array.from({ length: 500 }, (_, i) => `Sprint task ${i + 1}`),
    );
    expect(
      (
        await client.query(
          "SELECT 1 FROM codesync.task_events WHERE project_id=$1",
          [project],
        )
      ).rowCount,
    ).toBe(500);
  } finally {
    await system.close();
  }
}, 20000);
