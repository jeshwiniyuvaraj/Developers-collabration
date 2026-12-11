import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import supertest from "supertest";
import type { Response, Test } from "supertest";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApp } from "../../src/app.ts";
import { unavailable } from "../../src/middleware/errors.ts";
import { projectMissing } from "../../src/modules/projects/projects.policy.ts";
import { PasswordWork } from "../../src/modules/auth/auth.crypto.ts";
import { fixture } from "./support.ts";

const prefix = "/api/v1";
const projects = `${prefix}/projects`;
const password = "synthetic project verification password";
const route = (id: string) => `${projects}/${id}`;
const member = (id: string, user: string) => `${route(id)}/members/${user}`;
const scoped = (id: string) => `${projects}?workspace_id=${id}`;
type Auth = { cookie: string; csrf: string };
type Actor = Auth & { id: string };
let system: Awaited<ReturnType<typeof fixture>>;
let api: ReturnType<typeof supertest>;
let owner: Actor;
let admin: Actor;
let lead: Actor;
let collaborator: Actor;
let unassigned: Actor;
let foreign: Actor;
let space: string;
let elsewhere: string;

function session(response: Response): Auth {
  const cookies: unknown = response.headers["set-cookie"];
  const csrf: unknown = response.headers["x-csrf-token"];
  if (
    !Array.isArray(cookies) ||
    typeof cookies[0] !== "string" ||
    typeof csrf !== "string"
  )
    throw new Error("Expected a session and CSRF token");
  return { cookie: cookies[0].split(";")[0] ?? "", csrf };
}
function auth(request: Test, actor: Auth) {
  return request
    .set("Cookie", actor.cookie)
    .set("X-CSRF-Token", actor.csrf)
    .set("Origin", system.origin);
}
function collection(actor: Actor, query = "", workspace = space) {
  return auth(api.get(scoped(workspace) + query), actor);
}
function create(
  actor = owner,
  fields: Record<string, unknown> = {},
  workspace = space,
) {
  return auth(api.post(projects), actor).send({
    workspace_id: workspace,
    name: "Delivery plan",
    ...fields,
  });
}
function assign(id: string, target: Actor, role = "member", actor = owner) {
  return auth(api.post(`${route(id)}/members`), actor).send({
    member_id: target.id,
    role,
  });
}
async function workspace(actor: Actor, name: string) {
  const response = await auth(api.post(`${prefix}/workspaces`), actor)
    .send({ name, slug: name.toLowerCase().replaceAll(" ", "-") })
    .expect(201);
  return String(response.body.data.id);
}
async function seed(name: string, hash: string): Promise<Actor> {
  const id = randomUUID();
  const email = `${name}@projects.example.test`;
  await system.db.admin.query(
    "INSERT INTO codesync.users(id,email,password_hash,verified_at) VALUES ($1,$2,$3,now())",
    [id, email, hash],
  );
  await system.db.admin.query(
    "INSERT INTO codesync.profiles(user_id,display_name) VALUES ($1,$2)",
    [id, name],
  );
  const anonymous = session(await api.get(`${prefix}/auth/me`).expect(401));
  return {
    id,
    ...session(
      await auth(api.post(`${prefix}/auth/login`), anonymous)
        .send({ email, password })
        .expect(200),
    ),
  };
}

beforeAll(async () => {
  system = await fixture();
  api = supertest(system.app);
  const hash = await new PasswordWork(1).hash(password);
  owner = await seed("owner", hash);
  admin = await seed("admin", hash);
  lead = await seed("lead", hash);
  collaborator = await seed("collaborator", hash);
  unassigned = await seed("unassigned", hash);
  foreign = await seed("foreign", hash);
  space = await workspace(owner, "Project scope");
  elsewhere = await workspace(foreign, "Foreign scope");
  for (const actor of [admin, lead, collaborator, unassigned])
    await system.db.admin.query(
      "INSERT INTO codesync.workspace_members(workspace_id,user_id,role) VALUES ($1,$2,$3)",
      [space, actor.id, actor === admin ? "admin" : "member"],
    );
}, 20000);
afterAll(async () => {
  await system?.close();
});

test("M03-01–05: normalized create, atomic bootstrap, strict validation and visible keyset filters", async () => {
  const first = await create(owner, {
    name: "  Cafe\u0301 %_ Plan  ",
    deadline: "0001-01-01",
    description: "  first\r\n  second  ",
  }).expect(201);
  const id = String(first.body.data.id);
  expect(first.headers).toMatchObject({
    location: route(id),
    "cache-control": "no-store",
  });
  expect(first.body.data).toMatchObject({
    name: "Café %_ Plan",
    deadline: "0001-01-01",
    description: "first\n  second",
    archive_state: "active",
  });
  const duplicate = await create(owner, {
    name: "Café %_ Plan",
    deadline: "9999-12-31",
  }).expect(201);
  expect(duplicate.body.data.id).not.toBe(id);
  await create(owner, { name: "Café another plan" }).expect(201);
  await assign(id, collaborator).expect(201);
  expect(
    (await auth(api.get(`${route(id)}/members`), owner).expect(200)).body.data
      .items,
  ).toContainEqual(
    expect.objectContaining({ user_id: owner.id, role: "lead" }),
  );
  const q =
    "&q=caf%C3%A9%20%25_&status=planned&deadline_from=0001-01-01&deadline_to=9999-12-31&limit=1";
  const page = await collection(owner, q).expect(200);
  const cursor = String(page.body.data.next_cursor);
  expect(page.body.data.items).toHaveLength(1);
  const second = await collection(
    owner,
    q + "&cursor=" + encodeURIComponent(cursor),
  ).expect(200);
  expect(second.body.data.items).toHaveLength(1);
  expect(second.body.data.items[0].id).not.toBe(page.body.data.items[0].id);
  expect(second.body.data.next_cursor).toBeNull();
  await collection(
    collaborator,
    q + "&cursor=" + encodeURIComponent(cursor),
  ).expect(400);
  await collection(
    owner,
    "&q=another&cursor=" + encodeURIComponent(cursor),
  ).expect(400);
  const visible = await collection(collaborator, q).expect(200);
  expect(
    visible.body.data.items.map((item: { id: string }) => item.id),
  ).toEqual([id]);
  expect((await collection(unassigned).expect(200)).body.data).toEqual({
    items: [],
    next_cursor: null,
  });
  for (const fields of [
    { name: " " },
    { name: "a".repeat(101) },
    { status: "completed" },
    { deadline: "2025-02-29" },
    { unexpected: "field" },
  ])
    await create(owner, fields).expect(400);
  await auth(api.patch(route(id)), owner)
    .send({})
    .expect(400);
  await auth(api.post(projects), owner)
    .type("json")
    .send(
      `{"workspace_id":"${space}","workspace\\u005fid":"${space}","name":"Duplicate property"}`,
    )
    .expect(400);
  await collection(owner, "&limit=2&limit=3").expect(400);
  await collection(
    owner,
    "&deadline_from=2026-02-01&deadline_to=2026-01-31",
  ).expect(400);
  await system.db.admin
    .query(`CREATE FUNCTION codesync.fail_project_bootstrap() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic bootstrap failure'; END; $$;
    CREATE TRIGGER fail_project_bootstrap BEFORE INSERT ON codesync.project_members
      FOR EACH ROW EXECUTE FUNCTION codesync.fail_project_bootstrap()`);
  try {
    await create(owner, { name: "Rollback proof" }).expect(500);
    const { rows } = await system.db.admin.query(
      "SELECT id FROM codesync.projects WHERE name = 'Rollback proof'",
    );
    expect(rows).toHaveLength(0);
  } finally {
    await system.db.admin.query(
      "DROP TRIGGER fail_project_bootstrap ON codesync.project_members; DROP FUNCTION codesync.fail_project_bootstrap()",
    );
  }
});

test("M03-06–08 and M03-S01–05: grants, concealment, self restrictions, continuity and revocation", async () => {
  const id = String((await create(admin).expect(201)).body.data.id);
  await create(unassigned).expect(403);
  await create(foreign).expect(404);
  await api
    .post(projects)
    .send({ workspace_id: space, name: "Anonymous" })
    .expect(401);
  await collection(owner, "", elsewhere).expect(404);
  const foreignProject = String(
    (await create(foreign, {}, elsewhere).expect(201)).body.data.id,
  );
  const hidden = await auth(api.get(route(foreignProject)), owner).expect(404);
  expect(
    (await auth(api.get(route(randomUUID())), owner).expect(404)).body,
  ).toEqual(hidden.body);
  await auth(api.patch(route(foreignProject)), owner)
    .send({ name: "Concealed" })
    .expect(404);
  await auth(api.get(route(id)), unassigned).expect(404);
  await assign(id, foreign).expect(404);
  await assign(id, lead, "lead", admin).expect(403);
  await auth(api.patch(member(id, admin.id)), owner)
    .send({ role: "member" })
    .expect(409)
    .expect(({ body }) => expect(body.error.code).toBe("LAST_PROJECT_LEAD"));
  await assign(id, lead, "lead").expect(201);
  await assign(id, collaborator, "member", lead).expect(201);
  await assign(id, collaborator, "lead").expect(409);
  const roster = await auth(
    api.get(`${route(id)}/members?limit=1`),
    collaborator,
  ).expect(200);
  expect(Object.keys(roster.body.data.items[0]).sort()).toEqual([
    "assigned_at",
    "display_name",
    "role",
    "updated_at",
    "user_id",
  ]);
  await auth(api.patch(route(id)), lead)
    .send({ name: "Lead update" })
    .expect(200);
  const second = String((await create().expect(201)).body.data.id);
  await auth(api.patch(route(second)), lead)
    .send({ name: "Different project" })
    .expect(404);
  await auth(api.patch(route(id)), collaborator)
    .send({ name: "Denied update" })
    .expect(403);
  await auth(api.delete(member(id, lead.id)), lead).expect(403);
  await auth(api.delete(member(id, lead.id)), admin).expect(403);
  await auth(api.patch(member(id, admin.id)), lead)
    .send({ role: "member" })
    .expect(403);
  await auth(api.patch(member(id, admin.id)), owner)
    .send({ role: "member" })
    .expect(200);
  await auth(api.delete(member(id, collaborator.id)), lead).expect(204);
  await auth(api.get(route(id)), collaborator).expect(404);
  await auth(api.post(`${prefix}/workspaces/${space}/leave`), lead)
    .expect(409)
    .expect(({ body }) =>
      expect(body.error.code).toBe("MEMBERSHIP_DEPENDENCY"),
    );
  await auth(api.get(route(id)), lead).expect(200);
  await auth(api.patch(member(id, admin.id)), owner)
    .send({ role: "lead" })
    .expect(200);
  await auth(api.post(`${prefix}/workspaces/${space}/leave`), lead).expect(204);
  await system.db.admin.query(
    "INSERT INTO codesync.workspace_members(workspace_id,user_id,role) VALUES ($1,$2,'member')",
    [space, lead.id],
  );
  await auth(api.get(route(id)), lead).expect(404);
});

test("M03-09/10/12–14 and M03-S06–08: milestones, state transitions, safe progress and archived history", async () => {
  const id = String(
    (await create(owner, { deadline: "2000-01-01" }).expect(201)).body.data.id,
  );
  const base = route(id);
  await assign(id, collaborator).expect(201);
  await auth(api.patch(base), owner).send({ status: "completed" }).expect(409);
  for (const status of [
    "on_hold",
    "planned",
    "in_progress",
    "completed",
    "completed",
    "in_progress",
  ])
    await auth(api.patch(base), owner).send({ status }).expect(200);
  const detail = await auth(api.get(base), collaborator).expect(200);
  expect(detail.body.data).toMatchObject({
    progress: { state: "unavailable" },
    actions: { edit: false, archive: false },
  });
  expect(detail.body.data.deadline).toBe("2000-01-01");
  expect(
    (await auth(api.patch(base), owner).send({ deadline: null }).expect(200))
      .body.data.deadline,
  ).toBeNull();
  const child = `${base}/milestones`;
  await auth(api.post(child), collaborator)
    .send({ title: "No permission", due_date: "2028-02-29" })
    .expect(403);
  await auth(api.post(child), owner)
    .send({ title: "Invalid date", due_date: "0000-01-01" })
    .expect(400);
  await auth(api.post(child), owner)
    .send({ title: "Invalid date", due_date: "2026-04-31" })
    .expect(400);
  await auth(api.post(child), owner)
    .send({
      title: "Optional property",
      due_date: "2028-02-29",
      description: "Excluded",
    })
    .expect(400);
  const created = await auth(api.post(child), owner)
    .send({ title: "First release", due_date: "2028-02-29" })
    .expect(201);
  await auth(api.post(child), owner)
    .send({ title: "First release", due_date: "0001-01-01" })
    .expect(201);
  const milestone = String(created.headers.location);
  await auth(api.get(milestone), collaborator).expect(200);
  const separate = String((await create().expect(201)).body.data.id);
  const separateMilestone = await auth(
    api.post(`${route(separate)}/milestones`),
    owner,
  )
    .send({ title: "Different project milestone", due_date: "2028-02-29" })
    .expect(201);
  await auth(
    api.get(String(separateMilestone.headers.location)),
    collaborator,
  ).expect(404);
  await auth(api.patch(milestone), foreign)
    .send({ status: "completed" })
    .expect(404);
  await auth(api.patch(milestone), owner)
    .send({ status: "completed" })
    .expect(200);
  await auth(api.patch(milestone), owner)
    .send({ status: "planned" })
    .expect(409);
  await auth(api.patch(milestone), owner)
    .send({ status: "in_progress", due_date: "9999-12-31" })
    .expect(200);
  const list = await auth(api.get(child + "?limit=1"), owner).expect(200);
  expect(list.body.data.items[0].due_date).toBe("0001-01-01");
  const next = encodeURIComponent(String(list.body.data.next_cursor));
  expect(
    (await auth(api.get(child + "?cursor=" + next), owner).expect(200)).body
      .data.items[0].id,
  ).toBe(created.body.data.id);
  const archive = `${base}/archive`;
  await auth(api.post(archive), collaborator).expect(403);
  await auth(api.post(archive), foreign).expect(404);
  await api
    .post(archive)
    .set("Cookie", owner.cookie)
    .set("Origin", system.origin)
    .expect(403);
  await api
    .post(archive)
    .set("Cookie", owner.cookie)
    .set("X-CSRF-Token", owner.csrf)
    .expect(403);
  await auth(api.post(archive), owner)
    .set("Origin", "https://example.test")
    .expect(403);
  await auth(api.post(archive), owner)
    .set("X-CSRF-Token", "invalid")
    .expect(403);
  await auth(api.post(archive), owner).send({ extra: true }).expect(400);
  const first = await auth(api.post(archive), owner).expect(200);
  const repeated = await auth(api.post(archive), owner).expect(200);
  await auth(api.post(archive), foreign).expect(404);
  expect(repeated.body).toEqual(first.body);
  expect(first.body.data).toMatchObject({
    archive_state: "archived",
    status: "in_progress",
  });
  await auth(api.patch(base), owner)
    .send({ name: "Forbidden edit" })
    .expect(409);
  await auth(api.patch(milestone), owner)
    .send({ status: "completed" })
    .expect(409);
  await auth(api.post(child), owner)
    .send({ title: "Archived write", due_date: "2028-02-29" })
    .expect(409);
  await assign(id, unassigned).expect(409);
  await auth(api.patch(member(id, collaborator.id)), owner)
    .send({ role: "lead" })
    .expect(409);
  await auth(api.delete(member(id, collaborator.id)), owner).expect(409);
  await auth(api.get(child), collaborator).expect(200);
  expect(
    (await collection(collaborator, "&archive_state=archived").expect(200)).body
      .data.items,
  ).toContainEqual(expect.objectContaining({ id }));
  expect(
    system.logs.filter(
      (entry) =>
        entry.event === "project_archived" && entry.fields?.project_id === id,
    ),
  ).toHaveLength(1);
  await auth(api.delete(milestone), owner).expect(404);
  await auth(api.delete(base), owner).expect(404);
});

async function queued(count: number) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const { rowCount } = await system.db.admin.query(
      `SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
       AND wait_event_type = 'Lock' AND query LIKE 'SELECT id FROM codesync.workspaces%FOR UPDATE'`,
    );
    if ((rowCount ?? 0) >= count) return;
    await delay(15);
  }
  throw new Error("Expected requests to queue on the workspace lock");
}

test("M03-I04: temporary canonical failure falls back and authorization still fails closed", async () => {
  const id = String((await create().expect(201)).body.data.id);
  let state: "down" | "empty" | "open" | "denied" = "down";
  let calls = 0;
  const injected = await createApp(system.config, system.pool, () => {}, {
    async progress(principal, scope) {
      calls++;
      expect(principal.userId).toBe(owner.id);
      expect(scope).toEqual({ workspace_id: space, project_id: id });
      if (state === "down") throw unavailable();
      if (state === "denied") throw projectMissing();
      return {
        state: "available",
        completed_task_count: 0,
        total_eligible_task_count: state === "empty" ? 0 : 2,
        percentage: state === "empty" ? null : 0,
        as_of: "2026-12-10T00:00:00.000Z",
      };
    },
  });
  const injectedApi = supertest(injected.app);
  try {
    await auth(injectedApi.get(route(id)), foreign).expect(404);
    expect(calls).toBe(0);
    expect(
      (await auth(injectedApi.get(route(id)), owner).expect(200)).body.data
        .progress,
    ).toEqual({ state: "unavailable" });
    state = "empty";
    expect(
      (await auth(injectedApi.get(route(id)), owner).expect(200)).body.data
        .progress,
    ).toMatchObject({
      state: "available",
      completed_task_count: 0,
      total_eligible_task_count: 0,
      percentage: null,
    });
    state = "open";
    expect(
      (await auth(injectedApi.get(route(id)), owner).expect(200)).body.data
        .progress,
    ).toMatchObject({
      state: "available",
      total_eligible_task_count: 2,
      percentage: 0,
    });
    state = "denied";
    await auth(injectedApi.get(route(id)), owner).expect(404);
  } finally {
    await injected.close();
  }
});

test("M03-S01/S09: revoked or unverified sessions, safe errors and shared throttling", async () => {
  const hash = await new PasswordWork(1).hash(password);
  const pending = await seed("verification-lost", hash);
  await system.db.admin.query(
    "UPDATE codesync.users SET verified_at=NULL WHERE id=$1",
    [pending.id],
  );
  await create(pending)
    .expect(403)
    .expect(({ body }) =>
      expect(body.error.code).toBe("EMAIL_VERIFICATION_REQUIRED"),
    );
  const revoked = await seed("session-closed", hash);
  await auth(api.post(`${prefix}/auth/logout`), revoked).expect(200);
  await create(revoked).expect(401);
  const id = String(
    (
      await create(owner, {
        name: "Redact this project name",
        description: "Redact this private description",
      }).expect(201)
    ).body.data.id,
  );
  const entries = system.logs.filter(
    (entry) => entry.fields?.project_id === id,
  );
  expect(entries).toHaveLength(1);
  expect(JSON.stringify(entries)).not.toContain("Redact this");
  const limited = await createApp(
    { ...system.config, RATE_SCOPED_READS: 1 },
    system.pool,
    () => {},
  );
  try {
    const limitedApi = supertest(limited.app);
    await auth(limitedApi.get(route(id)), owner).expect(200);
    const response = await auth(limitedApi.get(route(id)), owner).expect(429);
    expect(Number(response.headers["retry-after"])).toBeGreaterThan(0);
    expect(response.body.error.code).toBe("RATE_LIMITED");
  } finally {
    await limited.close();
  }
});

test("M03-D03: audit and lock order for archive and milestone writes in both commit orders", async () => {
  for (const archiveFirst of [true, false]) {
    const id = String((await create().expect(201)).body.data.id);
    const base = route(id);
    const barrier = await system.db.admin.connect();
    try {
      await barrier.query("BEGIN");
      await barrier.query(
        "SELECT id FROM codesync.workspaces WHERE id = $1 FOR UPDATE",
        [space],
      );
      const archive = () =>
        auth(api.post(`${base}/archive`), owner)
          .expect(200)
          .then((response) => response.body.data);
      const write = () =>
        auth(api.post(`${base}/milestones`), admin)
          .send({ title: "Concurrent milestone", due_date: "2028-01-01" })
          .expect(archiveFirst ? 409 : 201)
          .then((response) => response.body.data);
      const one = (archiveFirst ? archive : write)();
      await queued(1);
      const two = (archiveFirst ? write : archive)();
      await queued(2);
      await barrier.query("COMMIT");
      await Promise.all([one, two]);
      const list = await auth(api.get(`${base}/milestones`), owner).expect(200);
      expect(list.body.data.items).toHaveLength(archiveFirst ? 0 : 1);
    } finally {
      await barrier.query("ROLLBACK");
      barrier.release();
    }
  }
});

test("M03-D03: competing archives commit one transition and archive fences a queued assignment", async () => {
  const id = String((await create().expect(201)).body.data.id);
  const barrier = await system.db.admin.connect();
  try {
    await barrier.query("BEGIN");
    await barrier.query(
      "SELECT id FROM codesync.workspaces WHERE id = $1 FOR UPDATE",
      [space],
    );
    const archive = () =>
      auth(api.post(`${route(id)}/archive`), owner)
        .expect(200)
        .then((response) => response.body.data);
    const first = archive();
    await queued(1);
    const repeat = archive();
    await queued(2);
    const assignment = assign(id, unassigned)
      .expect(409)
      .then((response) => response.body.error.code);
    await queued(3);
    await barrier.query("COMMIT");
    const [archived, repeated, error] = await Promise.all([
      first,
      repeat,
      assignment,
    ]);
    expect(archived).toEqual(repeated);
    expect(error).toBe("PROJECT_ARCHIVED");
    expect(
      system.logs.filter(
        (entry) =>
          entry.event === "project_archived" && entry.fields?.project_id === id,
      ),
    ).toHaveLength(1);
  } finally {
    await barrier.query("ROLLBACK");
    barrier.release();
  }
});

test("M03-D02/D04: concurrent grants and lead demotions, rollback and archived exit cleanup", async () => {
  const id = String((await create().expect(201)).body.data.id);
  const concurrent = await Promise.all([
    assign(id, unassigned),
    assign(id, unassigned),
  ]);
  expect(concurrent.map((response) => response.status).sort()).toEqual([
    201, 409,
  ]);
  const project = String((await create(admin).expect(201)).body.data.id);
  await assign(project, lead, "lead").expect(201);
  const demote = (target: Actor) =>
    auth(api.patch(member(project, target.id)), owner).send({ role: "member" });
  const decisions = await Promise.all([demote(admin), demote(lead)]);
  expect(decisions.map((response) => response.status).sort()).toEqual([
    200, 409,
  ]);
  await auth(api.post(`${route(id)}/archive`), owner).expect(200);
  await system.db.admin
    .query(`CREATE FUNCTION codesync.fail_project_removal() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic delete failure'; END; $$;
    CREATE TRIGGER fail_project_removal BEFORE DELETE ON codesync.project_members
      FOR EACH ROW EXECUTE FUNCTION codesync.fail_project_removal()`);
  try {
    await auth(
      api.post(`${prefix}/workspaces/${space}/leave`),
      unassigned,
    ).expect(500);
    await auth(api.get(route(id)), unassigned).expect(200);
  } finally {
    await system.db.admin.query(
      "DROP TRIGGER fail_project_removal ON codesync.project_members; DROP FUNCTION codesync.fail_project_removal()",
    );
  }
  await auth(
    api.post(`${prefix}/workspaces/${space}/leave`),
    unassigned,
  ).expect(204);
  await auth(api.get(route(id)), unassigned).expect(404);
  expect(
    (
      await auth(api.get(`${route(id)}/members`), owner).expect(200)
    ).body.data.items.map((item: { user_id: string }) => item.user_id),
  ).not.toContain(unassigned.id);
});

test("M03-D04: workspace exit and assignment reauthorize in either lock order", async () => {
  for (const exitFirst of [true, false]) {
    await system.db.admin.query(
      "INSERT INTO codesync.workspace_members(workspace_id,user_id,role) VALUES ($1,$2,'member')",
      [space, unassigned.id],
    );
    const id = String((await create().expect(201)).body.data.id);
    const barrier = await system.db.admin.connect();
    try {
      await barrier.query("BEGIN");
      await barrier.query(
        "SELECT id FROM codesync.workspaces WHERE id = $1 FOR UPDATE",
        [space],
      );
      const exit = () =>
        auth(api.post(`${prefix}/workspaces/${space}/leave`), unassigned)
          .expect(204)
          .then(() => undefined);
      const assignment = () =>
        assign(id, unassigned)
          .expect(exitFirst ? 404 : 201)
          .then(() => undefined);
      const first = (exitFirst ? exit : assignment)();
      await queued(1);
      const second = (exitFirst ? assignment : exit)();
      await queued(2);
      await barrier.query("COMMIT");
      await Promise.all([first, second]);
      await auth(api.get(route(id)), unassigned).expect(404);
      expect(
        (
          await system.db.admin.query(
            "SELECT 1 FROM codesync.project_members WHERE project_id=$1 AND user_id=$2",
            [id, unassigned.id],
          )
        ).rowCount,
      ).toBe(0);
    } finally {
      await barrier.query("ROLLBACK");
      barrier.release();
    }
  }
});
