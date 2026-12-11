import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import supertest from "supertest";
import type { Response, Test } from "supertest";
import { afterAll, beforeAll, expect, test } from "vitest";
import { PasswordWork } from "../../src/modules/auth/auth.crypto.ts";
import { createApp } from "../../src/app.ts";
import { fixture } from "./support.ts";

const prefix = "/api/v1";
const tasks = prefix + "/tasks";
const sprints = prefix + "/sprints";
const password = "synthetic task board test password";
type Auth = { cookie: string; csrf: string };
type Actor = Auth & { id: string; sessionId: string };
type Scope = { workspace_id: string; project_id: string };
let system: Awaited<ReturnType<typeof fixture>>;
let api: ReturnType<typeof supertest>;
let owner: Actor,
  member: Actor,
  other: Actor,
  outsider: Actor,
  admin: Actor,
  lead: Actor;
let workspace: string, foreignWorkspace: string;

function credentials(response: Response): Auth {
  const cookie = response.headers["set-cookie"]?.[0]?.split(";")[0];
  const csrf: unknown = response.headers["x-csrf-token"];
  if (typeof cookie !== "string" || typeof csrf !== "string")
    throw new Error("Missing test credentials");
  return { cookie, csrf };
}
function request(r: Test, actor: Auth = owner) {
  return r
    .set("Cookie", actor.cookie)
    .set("Origin", system.origin)
    .set("X-CSRF-Token", actor.csrf);
}
function item(path: string, id: string) {
  return path + "/" + id;
}
function list(
  path: string,
  scope: Scope,
  filters: Record<string, string> = {},
) {
  return path + "?" + new URLSearchParams({ ...scope, ...filters });
}
function patch(
  path: string,
  id: string,
  version: number,
  data: Record<string, unknown>,
  actor: Actor = owner,
) {
  return request(api.patch(item(path, id)), actor).send({ ...data, version });
}
function createTask(
  scope: Scope,
  data: Record<string, unknown> = {},
  actor: Actor = owner,
) {
  return request(api.post(tasks), actor).send({
    ...scope,
    title: "Example task",
    ...data,
  });
}
function createSprint(scope: Scope, data: Record<string, unknown> = {}) {
  return request(api.post(sprints)).send({
    ...scope,
    name: "Sprint plan",
    start_date: "2026-12-01",
    end_date: "2026-12-20",
    ...data,
  });
}
function bodyId(response: Response) {
  return String(response.body.data.id);
}

async function account(
  name: string,
  hash: string,
  verified = true,
): Promise<Actor> {
  const id = randomUUID();
  const email = name + "@tasks.example.test";
  await system.db.admin.query(
    "INSERT INTO codesync.users(id,email,password_hash,verified_at) VALUES ($1,$2,$3,$4)",
    [id, email, hash, verified ? new Date() : null],
  );
  await system.db.admin.query(
    "INSERT INTO codesync.profiles(user_id,display_name) VALUES ($1,$2)",
    [id, name],
  );
  const anonymous = credentials(await api.get(prefix + "/auth/me").expect(401));
  const response = await request(api.post(prefix + "/auth/login"), anonymous)
    .send({ email, password })
    .expect(200);
  const auth = credentials(response);
  return {
    id,
    ...auth,
    sessionId: decodeURIComponent(auth.cookie.split("=")[1] ?? ""),
  };
}
async function makeWorkspace(actor: Actor, name: string) {
  return bodyId(
    await request(api.post(prefix + "/workspaces"), actor)
      .send({ name, slug: name.toLowerCase().replaceAll(" ", "-") })
      .expect(201),
  );
}
async function makeProject(space = workspace, actor = owner): Promise<Scope> {
  const project = bodyId(
    await request(api.post(prefix + "/projects"), actor)
      .send({ workspace_id: space, name: "Task project" })
      .expect(201),
  );
  return { workspace_id: space, project_id: project };
}
function grant(scope: Scope, actor: Actor, role = "member") {
  return request(api.post(`${prefix}/projects/${scope.project_id}/members`))
    .send({ member_id: actor.id, role })
    .expect(201);
}
function close(id: string, version: number) {
  return request(api.post(item(sprints, id) + "/close")).send({ version });
}
const board = (scope: Scope, status?: string) =>
  list(tasks, scope, {
    view: "board",
    sprint_id: "backlog",
    ...(status ? { status } : {}),
  });

beforeAll(async () => {
  system = await fixture(undefined, { RATE_SCOPED_WRITES: "1000" });
  api = supertest(system.app);
  const hash = await new PasswordWork(1).hash(password);
  owner = await account("owner", hash);
  member = await account("member", hash);
  other = await account("other", hash);
  outsider = await account("outsider", hash);
  admin = await account("admin", hash);
  lead = await account("lead", hash);
  workspace = await makeWorkspace(owner, "Task workspace");
  foreignWorkspace = await makeWorkspace(outsider, "Foreign task workspace");
  await system.db.admin.query(
    "INSERT INTO codesync.workspace_members(workspace_id,user_id,role) SELECT $1, input.id, input.role FROM unnest($2::uuid[],$3::text[]) input(id,role)",
    [
      workspace,
      [member.id, other.id, admin.id, lead.id],
      ["member", "member", "admin", "member"],
    ],
  );
}, 25000);

afterAll(async () => {
  await system?.close();
});

test("strict REST validation, scoped visibility and property-level actions", async () => {
  const scope = await makeProject();
  const foreign = await makeProject(foreignWorkspace, outsider);
  await grant(scope, member);
  await grant(scope, lead, "lead");
  await api.get(list(tasks, scope)).expect(401);
  await api
    .post(tasks)
    .set("Cookie", owner.cookie)
    .set("Origin", system.origin)
    .send(scope)
    .expect(403);
  await request(api.get(list(tasks, scope)), owner)
    .set("Origin", "https://invalid.example.test")
    .expect(403);
  await request(api.get(list(tasks, scope)), other).expect(404);
  await request(
    api.get(list(tasks, { ...scope, workspace_id: foreignWorkspace })),
    owner,
  ).expect(404);
  await request(api.get(list(tasks, scope) + "&limit=1&limit=2")).expect(400);
  await request(api.get(list(tasks, scope, { view: "board" }))).expect(400);
  await request(api.get(list(tasks, scope, { due_from: "2027-02-29" }))).expect(
    400,
  );
  const foreignSprint = bodyId(
    await request(api.post(sprints), outsider)
      .send({
        ...foreign,
        name: "Foreign sprint",
        start_date: "2026-12-01",
        end_date: "2026-12-20",
      })
      .expect(201),
  );
  await request(
    api.get(list(tasks, scope, { sprint_id: foreignSprint })),
  ).expect(404);
  await createTask(scope, { assignee_id: admin.id }).expect(404);
  await createTask(scope, { status: "done" }).expect(400);
  await createTask(scope, {}, member).expect(403);
  await createTask(scope, {}, admin).expect(201);
  await createTask(scope, {}, lead).expect(201);
  const created = await createTask(scope, {
    title: "  Cafe\u0301 %_ work  ",
    description: "  note\r\n\tfollowup  ",
    due_date: "0001-01-01",
    assignee_id: member.id,
    status: "todo",
  }).expect(201);
  const id = bodyId(created);
  expect(created.headers).toMatchObject({
    location: item(tasks, id),
    "cache-control": "no-store",
  });
  expect(created.body.data).toMatchObject({
    title: "Café %_ work",
    description: "note\n\tfollowup",
    due_date: "0001-01-01",
    sprint_id: null,
    status: "todo",
    priority: "medium",
    version: 1,
  });
  expect(created.body.data).not.toHaveProperty("position");
  await request(api.get(item(tasks, id)), outsider).expect(404);
  const own = await request(api.get(item(tasks, id)), member).expect(200);
  expect(own.body.data.actions).toMatchObject({
    edit_details: true,
    assign: false,
    move_sprint: false,
    reorder: true,
  });
  await patch(
    tasks,
    id,
    1,
    { title: "Task changes", assignee_id: member.id },
    member,
  ).expect(403);
  await patch(tasks, id, 999, { priority: "medium" }, member).expect(403);
  await patch(tasks, id, 1, { sprint_id: null }, member).expect(403);
  await patch(tasks, id, 1, { version: 1 }).expect(400);
  await request(api.patch(item(tasks, id)))
    .type("json")
    .send('{"version":1,"placement":{"kind":"first","kind":"last"}}')
    .expect(400);
  const search = await request(
    api.get(list(tasks, scope, { q: "CAFÉ %_", assignee_id: member.id })),
  ).expect(200);
  expect(search.body.data.items.map((task: { id: string }) => task.id)).toEqual(
    [id],
  );
  const first = await request(
    api.get(list(tasks, scope, { limit: "1" })),
  ).expect(200);
  const cursor = String(first.body.data.next_cursor);
  await request(api.get(list(tasks, scope, { cursor, q: "different" }))).expect(
    400,
  );
  await request(api.get(list(tasks, scope, { cursor })), member).expect(400);
  await request(api.get(list(tasks, scope, { cursor: cursor + "a" }))).expect(
    400,
  );
  await request(api.get(list(tasks, scope, { cursor }))).expect(200);
});

test("versions, transitions, no-ops, soft deletion and retained events", async () => {
  const scope = await makeProject();
  const created = await createTask(scope).expect(201);
  const id = bodyId(created);
  await patch(tasks, id, 1, { status: "done" })
    .expect(409)
    .expect(({ body }) => expect(body.error.code).toBe("TASK_STATUS_CONFLICT"));
  await patch(tasks, id, 1, { title: "  Example task  ", description: " " })
    .expect(200)
    .expect(({ body }) => {
      expect(body.data.version).toBe(1);
      expect(body.data.updated_at).toBe(created.body.data.updated_at);
    });
  await patch(tasks, id, 1, {
    status: "todo",
    description: "detail",
    priority: "high",
  }).expect(200);
  await patch(tasks, id, 2, { status: "done" }).expect(200);
  await patch(tasks, id, 2, { status: "done" })
    .expect(409)
    .expect(({ body }) =>
      expect(body.error.code).toBe("TASK_VERSION_CONFLICT"),
    );
  await patch(tasks, id, 3, { status: "in_progress" }).expect(200);
  await patch(tasks, id, 4, { status: "done", description: null }).expect(200);
  const events = await request(
    api.get(item(tasks, id) + "/events?limit=2"),
  ).expect(200);
  expect(
    events.body.data.items.map(
      (event: { new_status: string }) => event.new_status,
    ),
  ).toEqual(["done", "in_progress"]);
  const next = await request(
    api.get(
      item(tasks, id) +
        "/events?cursor=" +
        encodeURIComponent(String(events.body.data.next_cursor)),
    ),
  ).expect(200);
  expect(next.body.data.items).toHaveLength(2);
  await request(api.delete(item(tasks, id) + "?version=4")).expect(409);
  await request(api.delete(item(tasks, id) + "?version=5")).expect(204);
  await request(api.delete(item(tasks, id) + "?version=5")).expect(404);
  await request(api.get(item(tasks, id) + "/events")).expect(404);
  const rows = await system.pool.query(
    "SELECT deleted_at,position,assignee_id,version FROM codesync.tasks WHERE id=$1",
    [id],
  );
  expect(rows.rows[0]).toMatchObject({
    deleted_at: expect.any(Date),
    position: null,
    assignee_id: null,
    version: 6,
  });
  expect(
    (
      await system.pool.query(
        "SELECT 1 FROM codesync.task_events WHERE task_id=$1",
        [id],
      )
    ).rowCount,
  ).toBe(4);
});

test("canonical gaps, stale board boundaries, exact repack and concurrent versions", async () => {
  const scope = await makeProject();
  const a = bodyId(
    await createTask(scope, { title: "First", status: "todo" }).expect(201),
  );
  const b = bodyId(
    await createTask(scope, { title: "Second", status: "todo" }).expect(201),
  );
  const c = bodyId(
    await createTask(scope, { title: "Third", status: "todo" }).expect(201),
  );
  const d = bodyId(
    await createTask(scope, { title: "Fourth", status: "todo" }).expect(201),
  );
  await system.db.admin.query(
    "UPDATE codesync.tasks SET position = position + 100000 WHERE project_id=$1",
    [scope.project_id],
  );
  await system.db.admin.query(
    `UPDATE codesync.tasks t SET position=r.position FROM unnest($1::uuid[],$2::bigint[]) r(id,position) WHERE t.id=r.id`,
    [
      [a, b, c, d],
      [1, 2, 3, 4],
    ],
  );
  const page = await request(api.get(board(scope, "todo") + "&limit=1")).expect(
    200,
  );
  const token = String(page.body.data.next_cursor).split(".")[0] ?? "";
  expect(() =>
    JSON.parse(Buffer.from(token, "base64url").toString("utf8")),
  ).toThrow();
  await patch(tasks, d, 1, {
    placement: { kind: "between", before_id: a, after_id: b },
  }).expect(200);
  await request(
    api.get(
      board(scope, "todo") +
        "&cursor=" +
        encodeURIComponent(String(page.body.data.next_cursor)),
    ),
  )
    .expect(409)
    .expect(({ body }) => expect(body.error.code).toBe("TASK_ORDER_CONFLICT"));
  const result = await request(api.get(board(scope, "todo"))).expect(200);
  expect(
    result.body.data.items.map((task: { id: string; version: number }) => [
      task.id,
      task.version,
    ]),
  ).toEqual([
    [a, 1],
    [d, 2],
    [b, 1],
    [c, 1],
  ]);
  await patch(tasks, c, 1, {
    placement: { kind: "between", before_id: a, after_id: b },
  }).expect(409);
  await patch(tasks, c, 1, {
    placement: { kind: "between", before_id: a, after_id: randomUUID() },
  }).expect(404);
  await patch(tasks, c, 1, {
    placement: { kind: "between", before_id: a, after_id: c },
  }).expect(400);
  const sameCard = await Promise.all([
    patch(tasks, b, 1, { title: "Update A" }),
    patch(tasks, b, 1, { title: "Update B" }),
  ]);
  expect(sameCard.map((response) => response.status).sort()).toEqual([
    200, 409,
  ]);
  const different = await Promise.all([
    patch(tasks, a, 1, { placement: { kind: "last" } }),
    patch(tasks, c, 1, { placement: { kind: "first" } }),
  ]);
  expect(different.map((response) => response.status)).toEqual([200, 200]);
});

test("sprint activation, overlap, closure, replay, frozen progress and assignment cleanup", async () => {
  const scope = await makeProject();
  await grant(scope, member);
  const invalid = await createSprint(scope, { start_date: "2026-12-21" });
  expect(invalid.status).toBe(400);
  const a = bodyId(await createSprint(scope).expect(201));
  const b = bodyId(await createSprint(scope).expect(201));
  await close(a, 1)
    .expect(409)
    .expect(({ body }) =>
      expect(body.error.code).toBe("SPRINT_STATUS_CONFLICT"),
    );
  const activation = await Promise.all(
    [a, b].map((id) => patch(sprints, id, 1, { status: "active" })),
  );
  expect(activation.map((response) => response.status).sort()).toEqual([
    200, 409,
  ]);
  const winner = activation.find((response) => response.status === 200);
  if (!winner) throw new Error("Expected an active sprint");
  const active = bodyId(winner);
  const planned = active === a ? b : a;
  await patch(sprints, active, 2, { start_date: "2027-01-01" }).expect(400);
  const done = bodyId(
    await createTask(scope, { status: "todo", assignee_id: member.id }).expect(
      201,
    ),
  );
  const unfinished = bodyId(
    await createTask(scope, { status: "todo", assignee_id: member.id }).expect(
      201,
    ),
  );
  const alreadyBacklog = bodyId(
    await createTask(scope, {
      status: "backlog",
      assignee_id: member.id,
    }).expect(201),
  );
  await patch(tasks, done, 1, { status: "done", sprint_id: active }).expect(
    200,
  );
  await patch(tasks, unfinished, 1, {
    status: "in_progress",
    sprint_id: planned,
  }).expect(200);
  await patch(tasks, unfinished, 2, { sprint_id: active }).expect(200);
  await patch(tasks, alreadyBacklog, 1, { sprint_id: active }).expect(200);
  await request(api.get(item(sprints, active)))
    .expect(200)
    .expect(({ body }) =>
      expect(body.data.progress).toMatchObject({
        completed_task_count: 1,
        total_eligible_task_count: 3,
        basis: "current",
      }),
    );
  const closed = await close(active, 2).expect(200);
  expect(closed.body.data).toMatchObject({
    status: "closed",
    version: 3,
    progress: {
      completed_task_count: 1,
      total_eligible_task_count: 3,
      basis: "at_closure",
    },
  });
  await close(active, 2).expect(200);
  await close(active, 3).expect(200);
  await close(active, 1).expect(409);
  await patch(tasks, unfinished, 3, { status: "done" }).expect(409);
  await patch(tasks, done, 2, { title: "Change done card" })
    .expect(409)
    .expect(({ body }) => expect(body.error.code).toBe("SPRINT_CLOSED"));
  await patch(tasks, unfinished, 4, { sprint_id: active }).expect(409);
  expect(
    (await request(api.get(item(tasks, unfinished))).expect(200)).body.data,
  ).toMatchObject({ status: "backlog", sprint_id: null, version: 4 });
  expect(
    (
      await request(api.get(item(tasks, alreadyBacklog) + "/events")).expect(
        200,
      )
    ).body.data.items,
  ).toEqual([]);
  await patch(sprints, planned, 1, { status: "active" }).expect(200);
  await request(
    api.delete(`${prefix}/projects/${scope.project_id}/members/${member.id}`),
  ).expect(204);
  expect(
    (await request(api.get(item(tasks, done))).expect(200)).body.data,
  ).toMatchObject({ assignee_id: null, version: 3 });
  const audit = system.logs.filter(
    (entry) =>
      entry.event === "task_assignment_cleanup" &&
      entry.fields?.project_id === scope.project_id,
  );
  expect(audit).toHaveLength(1);
  expect(audit[0]?.fields).toMatchObject({ task_count: 3 });
  expect(
    system.logs.filter(
      (entry) =>
        entry.event === "sprint_closed" && entry.fields?.sprint_id === active,
    ),
  ).toHaveLength(1);
  await request(
    api.post(`${prefix}/projects/${scope.project_id}/archive`),
  ).expect(200);
  await close(active, 3)
    .expect(409)
    .expect(({ body }) => expect(body.error.code).toBe("PROJECT_ARCHIVED"));
  await request(api.get(item(tasks, done) + "/events")).expect(200);
  await patch(tasks, randomUUID(), 2, {
    title: "Missing archived task",
  }).expect(404);
});

test("rollback at transfer, event and final sprint update boundaries", async () => {
  const scope = await makeProject();
  const sprint = bodyId(await createSprint(scope).expect(201));
  await patch(sprints, sprint, 1, { status: "active" }).expect(200);
  const task = bodyId(await createTask(scope, { status: "todo" }).expect(201));
  await patch(tasks, task, 1, { sprint_id: sprint }).expect(200);
  for (const [table, event] of [
    ["tasks", "UPDATE"],
    ["task_events", "INSERT"],
    ["sprints", "UPDATE"],
  ] as const) {
    await system.db.ownerPool
      .query(`CREATE OR REPLACE FUNCTION codesync.fail_closure() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'synthetic internal detail'; END $$;
      CREATE TRIGGER fail_closure AFTER ${event} ON codesync.${table} FOR EACH ROW EXECUTE FUNCTION codesync.fail_closure()`);
    try {
      await close(sprint, 2)
        .expect(500)
        .expect(({ body }) =>
          expect(body.error).toEqual({
            code: "INTERNAL_ERROR",
            message: "Something went wrong.",
          }),
        );
      await request(api.get(item(tasks, task)))
        .expect(200)
        .expect(({ body }) =>
          expect(body.data).toMatchObject({
            sprint_id: sprint,
            status: "todo",
            version: 2,
          }),
        );
      await request(api.get(item(tasks, task) + "/events"))
        .expect(200)
        .expect(({ body }) => expect(body.data.items).toEqual([]));
      await request(api.get(item(sprints, sprint)))
        .expect(200)
        .expect(({ body }) =>
          expect(body.data).toMatchObject({ status: "active", version: 2 }),
        );
    } finally {
      await system.db.ownerPool.query(
        `DROP TRIGGER fail_closure ON codesync.${table}; DROP FUNCTION codesync.fail_closure()`,
      );
    }
  }
  expect(
    system.logs.some(
      (entry) =>
        entry.event === "sprint_closed" && entry.fields?.sprint_id === sprint,
    ),
  ).toBe(false);
  await close(sprint, 2).expect(200);
});

test("reporting uses current authorized scope and retains separate deletion and completion facts", async () => {
  const scope = await makeProject();
  const task = bodyId(await createTask(scope, { status: "todo" }).expect(201));
  await patch(tasks, task, 1, { status: "done" }).expect(200);
  await patch(tasks, task, 2, { status: "in_progress" }).expect(200);
  await patch(tasks, task, 3, { status: "done" }).expect(200);
  await request(api.delete(item(tasks, task) + "?version=4")).expect(204);
  const principal = (await system.sessions.find(owner.sessionId))?.principal;
  const foreignPrincipal = (await system.sessions.find(outsider.sessionId))
    ?.principal;
  if (!principal || !foreignPrincipal)
    throw new Error("Expected live reporting principals");
  const actor = { sessionId: owner.sessionId, principal };
  const facts = await system.taskFacts(actor, scope, async (source) => ({
    counts: await source.currentByStatus(),
    current: await source.currentPage(),
    completion: await source.completionPage(
      new Date("2000-01-01"),
      new Date("2100-01-01"),
    ),
  }));
  expect(facts.current.items).toEqual([]);
  expect(facts.counts).toEqual([]);
  expect(facts.completion.items).toHaveLength(2);
  expect(
    facts.completion.items.every(
      (row) => row.task_id === task && row.deleted_at,
    ),
  ).toBe(true);
  const denied = { sessionId: outsider.sessionId, principal: foreignPrincipal };
  await expect(
    system.taskFacts(denied, scope, (source) => source.currentByStatus()),
  ).rejects.toMatchObject({ code: "PROJECT_RESOURCE_NOT_FOUND" });
});

async function queued(scope: Scope, first: Test, second: Test) {
  const guard = await system.db.ownerPool.connect();
  const waits = async (count: number) => {
    for (let attempt = 0; attempt < 80; attempt++) {
      const result = await system.db.admin.query(
        "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'",
      );
      if ((result.rowCount ?? 0) >= count) return;
      await delay(8);
    }
    throw new Error("Expected a blocked concurrent request");
  };
  try {
    await guard.query("BEGIN");
    await guard.query(
      "SELECT id FROM codesync.projects WHERE id=$1 FOR UPDATE",
      [scope.project_id],
    );
    const a = first.then((response) => response);
    await waits(1);
    const b = second.then((response) => response);
    await waits(2);
    await guard.query("COMMIT");
    return await Promise.all([a, b]);
  } finally {
    await guard.query("ROLLBACK");
    guard.release();
  }
}

test("completion and closure serialize in either commit order", async () => {
  for (const completeFirst of [true, false]) {
    const scope = await makeProject();
    const sprint = bodyId(await createSprint(scope).expect(201));
    await patch(sprints, sprint, 1, { status: "active" }).expect(200);
    const task = bodyId(
      await createTask(scope, { status: "todo" }).expect(201),
    );
    await patch(tasks, task, 1, { sprint_id: sprint }).expect(200);
    const completion = patch(tasks, task, 2, { status: "done" });
    const closure = close(sprint, 2);
    const responses = completeFirst
      ? await queued(scope, completion, closure)
      : await queued(scope, closure, completion);
    expect(responses.map((response) => response.status)).toEqual(
      completeFirst ? [200, 200] : [200, 409],
    );
    await request(api.get(item(sprints, sprint)))
      .expect(200)
      .expect(({ body }) =>
        expect(body.data.progress.completed_task_count).toBe(
          completeFirst ? 1 : 0,
        ),
      );
    await request(api.get(item(tasks, task)))
      .expect(200)
      .expect(({ body }) =>
        expect(body.data).toMatchObject({
          sprint_id: completeFirst ? sprint : null,
          version: 3,
        }),
      );
  }
});

test("archive and closure use the same project guard in either commit order", async () => {
  for (const archiveFirst of [true, false]) {
    const scope = await makeProject();
    const sprint = bodyId(await createSprint(scope).expect(201));
    await patch(sprints, sprint, 1, { status: "active" }).expect(200);
    const archive = request(
      api.post(prefix + "/projects/" + scope.project_id + "/archive"),
    );
    const closure = close(sprint, 2);
    const responses = archiveFirst
      ? await queued(scope, archive, closure)
      : await queued(scope, closure, archive);
    expect(responses.map((response) => response.status)).toEqual(
      archiveFirst ? [200, 409] : [200, 200],
    );
    await request(api.get(item(sprints, sprint)))
      .expect(200)
      .expect(({ body }) =>
        expect(body.data.status).toBe(archiveFirst ? "active" : "closed"),
      );
  }
});

test("revocation and reassignment serialize and archived workspace exit clears Closed assignments", async () => {
  for (const assignFirst of [true, false]) {
    const scope = await makeProject();
    await grant(scope, member);
    const task = bodyId(await createTask(scope).expect(201));
    const assignment = patch(tasks, task, 1, { assignee_id: member.id });
    const removal = request(
      api.delete(
        prefix + "/projects/" + scope.project_id + "/members/" + member.id,
      ),
    );
    const responses = assignFirst
      ? await queued(scope, assignment, removal)
      : await queued(scope, removal, assignment);
    expect(responses.map((response) => response.status)).toEqual(
      assignFirst ? [200, 204] : [204, 404],
    );
    await request(api.get(item(tasks, task)))
      .expect(200)
      .expect(({ body }) =>
        expect(body.data).toMatchObject({
          assignee_id: null,
          version: assignFirst ? 3 : 1,
        }),
      );
  }
  const space = await makeWorkspace(owner, "Archived exit workspace");
  await system.db.admin.query(
    "INSERT INTO codesync.workspace_members(workspace_id,user_id,role) VALUES ($1,$2,'member')",
    [space, member.id],
  );
  const scope = await makeProject(space);
  await grant(scope, member);
  const sprint = bodyId(await createSprint(scope).expect(201));
  await patch(sprints, sprint, 1, { status: "active" }).expect(200);
  const task = bodyId(
    await createTask(scope, { status: "todo", assignee_id: member.id }).expect(
      201,
    ),
  );
  await patch(tasks, task, 1, { status: "done", sprint_id: sprint }).expect(
    200,
  );
  await close(sprint, 2).expect(200);
  await request(
    api.post(prefix + "/projects/" + scope.project_id + "/archive"),
  ).expect(200);
  await request(
    api.post(prefix + "/workspaces/" + space + "/leave"),
    member,
  ).expect(204);
  await request(api.get(item(tasks, task)), member).expect(404);
  await request(api.get(item(tasks, task)))
    .expect(200)
    .expect(({ body }) => {
      expect(body.data).toMatchObject({
        assignee_id: null,
        status: "done",
        sprint_id: sprint,
        version: 3,
      });
      expect(body.data.actions.assign).toBe(false);
    });
  await request(api.get(item(sprints, sprint)))
    .expect(200)
    .expect(({ body }) =>
      expect(body.data.progress).toMatchObject({
        completed_task_count: 1,
        total_eligible_task_count: 1,
        basis: "at_closure",
      }),
    );
});

test("grant deletion failure rolls back task cleanup and does not publish it", async () => {
  const scope = await makeProject();
  await grant(scope, member);
  const task = bodyId(
    await createTask(scope, { assignee_id: member.id }).expect(201),
  );
  await system.db.ownerPool.query(`CREATE TABLE codesync.protected_task_grant (
    project_id uuid NOT NULL, user_id uuid NOT NULL,
    FOREIGN KEY (project_id,user_id) REFERENCES codesync.project_members(project_id,user_id) ON DELETE RESTRICT
  )`);
  try {
    await system.db.ownerPool.query(
      "INSERT INTO codesync.protected_task_grant (project_id,user_id) VALUES ($1,$2)",
      [scope.project_id, member.id],
    );
    await request(
      api.delete(`${prefix}/projects/${scope.project_id}/members/${member.id}`),
    )
      .expect(409)
      .expect(({ body }) =>
        expect(body.error.code).toBe("PROJECT_MEMBERSHIP_DEPENDENCY"),
      );
    await request(api.get(item(tasks, task)), member)
      .expect(200)
      .expect(({ body }) =>
        expect(body.data).toMatchObject({ assignee_id: member.id, version: 1 }),
      );
    expect(
      system.logs.some(
        (event) =>
          event.event === "task_assignment_cleanup" &&
          event.fields?.project_id === scope.project_id,
      ),
    ).toBe(false);
  } finally {
    await system.db.ownerPool.query("DROP TABLE codesync.protected_task_grant");
  }
});

test("delete and update respect the first committed write", async () => {
  for (const deleteFirst of [true, false]) {
    const scope = await makeProject();
    const id = bodyId(await createTask(scope).expect(201));
    const deletion = request(api.delete(item(tasks, id) + "?version=1"));
    const update = patch(tasks, id, 1, { description: "In-flight edit" });
    const result = deleteFirst
      ? await queued(scope, deletion, update)
      : await queued(scope, update, deletion);
    expect(result.map((response) => response.status)).toEqual(
      deleteFirst ? [204, 404] : [200, 409],
    );
    await request(api.get(item(tasks, id))).expect(deleteFirst ? 404 : 200);
  }
});

test("locked projects time out safely and mutation throttling sets Retry-After", async () => {
  const scope = await makeProject();
  const id = bodyId(await createTask(scope).expect(201));
  const guard = await system.db.ownerPool.connect();
  try {
    await guard.query("BEGIN");
    await guard.query(
      "SELECT id FROM codesync.projects WHERE id=$1 FOR UPDATE",
      [scope.project_id],
    );
    await patch(tasks, id, 1, { title: "Blocked update" })
      .expect(503)
      .expect(({ body }) =>
        expect(body.error.code).toBe("SERVICE_UNAVAILABLE"),
      );
  } finally {
    await guard.query("ROLLBACK");
    guard.release();
  }
  await request(api.get(item(tasks, id)))
    .expect(200)
    .expect(({ body }) => expect(body.data.version).toBe(1));
  const restricted = await createApp(
    { ...system.config, RATE_SCOPED_WRITES: 1 },
    system.pool,
    () => {},
  );
  try {
    const limited = supertest(restricted.app);
    await request(limited.patch(item(tasks, id)))
      .send({ version: 1, title: "Throttled task" })
      .expect(200);
    const response = await request(limited.patch(item(tasks, id)))
      .send({ version: 2, title: "Rejected title" })
      .expect(429);
    expect(Number(response.headers["retry-after"])).toBeGreaterThan(0);
    expect(response.body.error.code).toBe("RATE_LIMITED");
  } finally {
    await restricted.close();
  }
});

test("local 500-card board workload at 30 concurrent CRUD clients", async () => {
  const scope = await makeProject();
  await system.db.ownerPool.query(
    `INSERT INTO codesync.tasks(id,project_id,created_by,title,title_key,position)
     SELECT gen_random_uuid(),$1,$2,'Performance task '||i,'performance task '||i, i*1024
     FROM generate_series(1,500) i`,
    [scope.project_id, owner.id],
  );
  async function measure(operation: () => PromiseLike<unknown>) {
    const start = performance.now();
    await operation();
    return performance.now() - start;
  }
  const timings = (
    await Promise.all(
      Array.from({ length: 30 }, async (_, index) => {
        if (index % 3 === 0) {
          let id = "";
          const created = await measure(async () => {
            id = bodyId(await createTask(scope).expect(201));
          });
          const patched = await measure(() =>
            patch(tasks, id, 1, { title: "Measured task" }).expect(200),
          );
          const deleted = await measure(() =>
            request(api.delete(item(tasks, id) + "?version=2")).expect(204),
          );
          return [created, patched, deleted];
        }
        return [
          await measure(() =>
            request(api.get(board(scope, "backlog"))).expect(200),
          ),
        ];
      }),
    )
  ).flat();
  const p95 =
    timings.sort((a, b) => a - b)[Math.ceil(timings.length * 0.95) - 1] ??
    Number.POSITIVE_INFINITY;
  console.info(
    `Module 04 local mixed CRUD p95 at 30 concurrent clients: ${Math.round(p95)} ms`,
  );
  expect(p95).toBeLessThan(500);
});
