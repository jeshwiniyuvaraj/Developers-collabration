import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import supertest from "supertest";
import type { Response, Test } from "supertest";
import {
  opaqueSecret,
  PasswordWork,
} from "../../src/modules/auth/auth.crypto.ts";
import { fixture } from "./support.ts";

const prefix = "/api/v1";
const password = "synthetic workspace passphrase";
let system: Awaited<ReturnType<typeof fixture>>;
let api: ReturnType<typeof supertest>;
let hash: string;
type Actor = { id: string; email: string; cookie: string; csrf: string };
type Workspace = { id: string; name: string; slug: string; role: string };

beforeAll(async () => {
  system = await fixture(undefined, {
    WORKSPACE_INVITATION_COOLDOWN_SECONDS: "1",
    SMTP_TIMEOUT_MS: "700",
  });
  api = supertest(system.app);
  hash = await new PasswordWork(1).hash(password);
}, 20000);
afterAll(async () => {
  await system?.close();
});

function session(response: Response) {
  const cookies: unknown = response.headers["set-cookie"];
  const csrf: unknown = response.headers["x-csrf-token"];
  if (
    !Array.isArray(cookies) ||
    typeof cookies[0] !== "string" ||
    typeof csrf !== "string"
  )
    throw new Error("Expected session and CSRF.");
  return { cookie: cookies[0].split(";")[0] ?? "", csrf };
}
function auth(request: Test, actor: Pick<Actor, "cookie" | "csrf">) {
  return request
    .set("Cookie", actor.cookie)
    .set("X-CSRF-Token", actor.csrf)
    .set("Origin", system.origin);
}
async function actor(name: string): Promise<Actor> {
  const id = randomUUID();
  const email = `${name}@workspaces.example.test`;
  await system.db.admin.query(
    "INSERT INTO codesync.users (id, email, password_hash, verified_at) VALUES ($1,$2,$3,now())",
    [id, email, hash],
  );
  await system.db.admin.query(
    "INSERT INTO codesync.profiles (user_id, display_name) VALUES ($1,$2)",
    [id, name],
  );
  const anonymous = session(await api.get(prefix + "/auth/me").expect(401));
  const verified = session(
    await auth(api.post(prefix + "/auth/login"), anonymous)
      .send({ email, password })
      .expect(200),
  );
  return { id, email, ...verified };
}
const path = (id: string) => `${prefix}/workspaces/${id}`;
const invites = (id: string) => `${path(id)}/invitations`;
const member = (workspace: string, user: string) =>
  `${path(workspace)}/members/${user}`;
const invitation = (id: string, method: string) =>
  `${prefix}/invitations/${id}/${method}`;
async function create(
  owner: Actor,
  slug: string,
  name = "Engineering",
): Promise<Workspace> {
  const response = await auth(api.post(prefix + "/workspaces"), owner)
    .send({ name, slug })
    .expect(201);
  expect(response.headers.location).toBe(path(response.body.data.id));
  return response.body.data;
}
async function add(id: string, viewer: Actor, role: string) {
  await system.db.admin.query(
    "INSERT INTO codesync.workspace_members (workspace_id, user_id, role) VALUES ($1,$2,$3)",
    [id, viewer.id, role],
  );
}
async function issue(
  owner: Actor,
  workspace: string,
  email: string,
  role = "member",
) {
  return auth(api.post(invites(workspace)), owner)
    .send({ email, role })
    .expect(201);
}
async function mailToken(email: string, index = 0) {
  const url = await system.sink.link(email, index);
  expect(url.origin).toBe(system.origin);
  expect(url.pathname).toMatch(/^\/invitations\/[^/]+$/);
  const token = new URLSearchParams(url.hash.slice(1)).get("token");
  if (!token) throw new Error("Missing invite token.");
  return token;
}
async function forceExpiry(id: string) {
  await system.db.admin.query(
    `UPDATE codesync.invitations SET created_at = statement_timestamp() - interval '2 days',
      issued_at = statement_timestamp() - interval '2 days', expires_at = statement_timestamp() - interval '1 day'
      WHERE id = $1`,
    [id],
  );
}

describe("Module 02 REST, PostgreSQL and SMTP", () => {
  test("creation rolls back on owner failure and normalized slug claims serialize across tenants", async () => {
    const owner = await actor("creator");
    await system.db.admin.query(`
      CREATE FUNCTION codesync.reject_test_owner() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'intentional owner failure'; END; $$;
      CREATE TRIGGER reject_test_owner BEFORE INSERT ON codesync.workspace_members
        FOR EACH ROW WHEN (NEW.role = 'owner') EXECUTE FUNCTION codesync.reject_test_owner();
    `);
    try {
      await auth(api.post(prefix + "/workspaces"), owner)
        .send({ name: "Rollback", slug: "rollback" })
        .expect(500);
      const result = await system.db.admin.query(
        "SELECT 1 FROM codesync.workspaces WHERE slug = 'rollback'",
      );
      expect(result.rowCount).toBe(0);
    } finally {
      await system.db.admin.query(
        "DROP TRIGGER reject_test_owner ON codesync.workspace_members; DROP FUNCTION codesync.reject_test_owner()",
      );
    }
    const other = await actor("other-creator");
    await create(owner, "one-name");
    await create(other, "other-name");
    const outcomes = await Promise.all([
      auth(api.post(prefix + "/workspaces"), owner).send({
        name: "Engineering",
        slug: " Racing-Slug ",
      }),
      auth(api.post(prefix + "/workspaces"), other).send({
        name: "Engineering",
        slug: "racing-slug",
      }),
    ]);
    expect(outcomes.map((response) => response.status).sort()).toEqual([
      201, 409,
    ]);
    expect(
      outcomes.find((response) => response.status === 409)?.body.error.code,
    ).toBe("SLUG_TAKEN");
  });

  test("list, details, private roster, settings, activity and validation apply the tenant and role policies", async () => {
    const owner = await actor("access-owner");
    const admin = await actor("access-admin");
    const regular = await actor("access-member");
    const foreign = await actor("foreign-user");
    const workspace = await create(owner, "access");
    const outside = await create(foreign, "outside");
    await add(workspace.id, admin, "admin");
    await add(workspace.id, regular, "member");
    await api.get(path(workspace.id)).expect(401);
    const absent = await auth(api.get(path(randomUUID())), foreign).expect(404);
    const hidden = await auth(api.get(path(workspace.id)), foreign).expect(404);
    expect(absent.body).toEqual(hidden.body);
    await auth(api.get(path("bad")), owner).expect(400);
    await auth(api.get(path(workspace.id) + "?activity_limit=1"), owner).expect(
      400,
    );
    await auth(
      api.get(path(workspace.id) + "?include=activity&activity_limit=1"),
      regular,
    ).expect(403);
    await auth(
      api.get(path(workspace.id) + "?include=activity&activity_limit=1"),
      admin,
    ).expect(200);
    await auth(api.patch(path(workspace.id)), admin)
      .send({ name: "Denied" })
      .expect(403);
    await auth(api.patch(path(workspace.id)), regular)
      .send({ name: "Denied" })
      .expect(403);
    await auth(api.patch(path(workspace.id)), owner)
      .send({ created_by: foreign.id })
      .expect(400);
    await api
      .patch(path(workspace.id))
      .set("Cookie", owner.cookie)
      .set("Origin", system.origin)
      .send({ name: "Denied" })
      .expect(403);
    await auth(api.patch(path(workspace.id)), owner)
      .set("Origin", "https://foreign.example.test")
      .send({ name: "Denied" })
      .expect(403);
    await auth(api.patch(path(workspace.id)), owner)
      .send({ slug: outside.slug })
      .expect(409);
    await auth(api.patch(path(workspace.id)), owner)
      .send({ name: "Updated", slug: " Updated-Slug " })
      .expect(200);
    const ownList = await auth(api.get(prefix + "/workspaces"), regular).expect(
      200,
    );
    expect(ownList.body.data.items).toEqual([
      {
        id: workspace.id,
        name: "Updated",
        role: "member",
        slug: "updated-slug",
      },
    ]);
    expect(ownList.headers["cache-control"]).toBe("no-store");
    const members = await auth(
      api.get(path(workspace.id) + "/members?role=admin"),
      regular,
    ).expect(200);
    expect(members.body.data.items).toEqual([
      {
        user_id: admin.id,
        display_name: "access-admin",
        role: "admin",
        joined_at: expect.any(String),
      },
    ]);
    await auth(api.get(prefix + "/profile/" + admin.id), regular).expect(404);
  });

  test("self actions, last-owner protection, transfer, committed handoff and scoped revocation", async () => {
    const owner = await actor("exit-owner");
    const target = await actor("exit-target");
    const stranger = await actor("exit-stranger");
    const workspace = await create(owner, "exit-scope");
    const outside = await create(owner, "exit-other");
    await add(workspace.id, target, "member");
    const exit = () => auth(api.post(path(workspace.id) + "/leave"), owner);
    const patch = (id: string, body: object) =>
      auth(api.patch(member(workspace.id, id)), owner).send(body);
    await exit()
      .expect(409)
      .expect((response) =>
        expect(response.body.error.code).toBe("LAST_OWNER"),
      );
    await patch(owner.id, { role: "admin" }).expect(403);
    await patch(owner.id, { action: "transfer_ownership" }).expect(403);
    await patch(stranger.id, { action: "transfer_ownership" }).expect(404);
    await auth(api.delete(member(workspace.id, owner.id)), owner).expect(403);
    await auth(api.patch(member(workspace.id, owner.id)), target)
      .send({ role: "member" })
      .expect(403);
    await auth(api.delete(member(workspace.id, owner.id)), target).expect(403);
    const changes: string[] = [];
    const release = system.workspaces.subscribe(async (change) => {
      const resolved = await system.workspaces.currentMembership(
        change.workspace_id,
        change.user_id,
      );
      changes.push(`${change.kind}:${resolved?.role ?? "absent"}`);
    });
    try {
      await patch(target.id, { action: "transfer_ownership" }).expect(200);
      const team = await auth(api.post(path(workspace.id) + "/teams"), target)
        .send({ name: "Delivery" })
        .expect(201);
      await auth(
        api.post(`${path(workspace.id)}/teams/${team.body.data.id}/members`),
        target,
      )
        .send({ user_id: owner.id })
        .expect(201);
      await auth(api.delete(member(workspace.id, owner.id)), target).expect(
        204,
      );
      await auth(api.get(path(workspace.id)), owner).expect(404);
      await auth(api.get(path(outside.id)), owner).expect(200);
      await auth(api.get(prefix + "/auth/me"), owner).expect(200);
      const original = await system.db.admin.query(
        "SELECT created_by FROM codesync.workspaces WHERE id = $1",
        [workspace.id],
      );
      expect(original.rows[0]?.created_by).toBe(owner.id);
      const joins = await system.db.admin.query(
        "SELECT 1 FROM codesync.team_members WHERE workspace_id = $1",
        [workspace.id],
      );
      expect(joins.rowCount).toBe(0);
      await expect
        .poll(() => changes)
        .toEqual(
          expect.arrayContaining([
            "role_changed:owner",
            "role_changed:admin",
            "removed:absent",
          ]),
        );
    } finally {
      release();
    }
  });

  test("competing Owners cannot both leave, and transfer racing target removal cannot leave an orphan", async () => {
    const owner = await actor("race-owner");
    const target = await actor("race-target");
    const workspace = await create(owner, "owner-race");
    await add(workspace.id, target, "owner");
    const latch = await system.db.ownerPool.connect();
    try {
      await latch.query("BEGIN");
      await latch.query(
        "SELECT 1 FROM codesync.workspaces WHERE id = $1 FOR UPDATE",
        [workspace.id],
      );
      const requests = Promise.all(
        [owner, target].map((user) =>
          auth(api.post(path(workspace.id) + "/leave"), user),
        ),
      );
      await expect
        .poll(
          async () => {
            const { rows } = await system.db.admin
              .query(`SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE 'SELECT id FROM codesync.workspaces%'`);
            return rows[0]?.count;
          },
          { timeout: 1500 },
        )
        .toBe(2);
      await latch.query("COMMIT");
      expect(
        (await requests).map((response) => response.status).sort(),
      ).toEqual([204, 409]);
    } finally {
      await latch.query("ROLLBACK");
      latch.release();
    }
    const transfer = await create(owner, "transfer-race");
    await add(transfer.id, target, "member");
    const both = await Promise.all([
      auth(api.patch(member(transfer.id, target.id)), owner).send({
        action: "transfer_ownership",
      }),
      auth(api.delete(member(transfer.id, target.id)), owner),
    ]);
    expect([
      [200, 403],
      [404, 204],
    ]).toContainEqual(both.map((response) => response.status));
    const owners = await system.db.admin.query(
      "SELECT user_id FROM codesync.workspace_members WHERE workspace_id=$1 AND role='owner'",
      [transfer.id],
    );
    expect(owners.rowCount).toBe(1);
  });

  test("invitation authority, verified redemption, concealment, replay, decline and expiry", async () => {
    const owner = await actor("invite-owner");
    const admin = await actor("invite-admin");
    const recipient = await actor("invite-recipient");
    const wrong = await actor("invite-wrong");
    const workspace = await create(owner, "invite-scope");
    await add(workspace.id, admin, "admin");
    await auth(api.post(invites(workspace.id)), wrong)
      .send({ email: recipient.email, role: "member" })
      .expect(404);
    await auth(api.post(invites(workspace.id)), admin)
      .send({ email: recipient.email, role: "admin" })
      .expect(403);
    await auth(api.post(invites(workspace.id)), owner)
      .send({ email: recipient.email, role: "owner" })
      .expect(400);
    await auth(api.post(invites(workspace.id)), owner)
      .send({ email: admin.email, role: "member" })
      .expect(409);
    const issued = await issue(
      owner,
      workspace.id,
      recipient.email.toUpperCase(),
      "admin",
    );
    const id: string = issued.body.data.invitation.id;
    const token = await mailToken(recipient.email);
    expect(issued.body.data.delivery_status).toBe("submitted");
    expect(issued.body.data.invitation.email).toBe(recipient.email);
    expect(JSON.stringify(issued.body)).not.toContain(token);
    expect(issued.body.data.invitation).not.toHaveProperty("token_hash");
    await auth(api.get(invites(workspace.id)), admin)
      .expect(200)
      .expect((response) => expect(response.body.data.items).toEqual([]));
    await auth(api.get(invites(workspace.id) + "?role=admin"), admin).expect(
      403,
    );
    await auth(api.post(invitation(id, "revoke")), admin).expect(404);
    await auth(api.post(invitation(id, "accept")), wrong)
      .send({ token })
      .expect(404);
    await auth(api.post(invitation(id, "accept")), recipient)
      .send({ token: opaqueSecret() })
      .expect(404);
    await system.db.admin.query(
      "UPDATE codesync.users SET verified_at = NULL WHERE id = $1",
      [recipient.id],
    );
    try {
      await auth(api.post(invitation(id, "accept")), recipient)
        .send({ token })
        .expect(403)
        .expect((response) =>
          expect(response.body.error.code).toBe("EMAIL_VERIFICATION_REQUIRED"),
        );
    } finally {
      await system.db.admin.query(
        "UPDATE codesync.users SET verified_at = now() WHERE id = $1",
        [recipient.id],
      );
    }
    await auth(api.get(path(workspace.id)), recipient).expect(404);
    const competing = await Promise.all(
      ["accept", "accept"].map((method) =>
        auth(api.post(invitation(id, method)), recipient).send({ token }),
      ),
    );
    expect(competing.map((response) => response.status).sort()).toEqual([
      200, 409,
    ]);
    expect(
      competing.find((response) => response.status === 200)?.body.data.workspace
        .role,
    ).toBe("admin");
    await auth(api.get(path(workspace.id)), recipient).expect(200);
    const invited = await issue(owner, workspace.id, wrong.email);
    const declinedId: string = invited.body.data.invitation.id;
    const declinedToken = await mailToken(wrong.email);
    await auth(api.post(invitation(declinedId, "decline")), wrong)
      .send({ token: declinedToken })
      .expect(200)
      .expect((response) =>
        expect(response.body.data).toEqual({ status: "declined" }),
      );
    await auth(api.get(path(workspace.id)), wrong).expect(404);
    const expired = await actor("invite-expired");
    const oldId: string = (await issue(owner, workspace.id, expired.email)).body
      .data.invitation.id;
    const oldToken = await mailToken(expired.email);
    await forceExpiry(oldId);
    await auth(api.post(invitation(oldId, "accept")), expired)
      .send({ token: oldToken })
      .expect(409);
    await auth(api.get(invites(workspace.id)), owner)
      .expect(200)
      .expect((response) => expect(response.body.data.items).toEqual([]));
    await pause(1050);
    await issue(owner, workspace.id, expired.email);
    const previous = await system.db.admin.query(
      "SELECT status FROM codesync.invitations WHERE id=$1",
      [oldId],
    );
    expect(previous.rows[0]?.status).toBe("expired");
    expect(JSON.stringify(system.logs)).not.toContain(token);
    expect(JSON.stringify(system.logs)).not.toContain(recipient.email);
  }, 15000);

  test("duplicate issue, cooldown, resend invalidation, revoke races and existing member protection", async () => {
    const owner = await actor("reissue-owner");
    const viewer = await actor("reissue-recipient");
    const another = await actor("reissue-existing");
    const workspace = await create(owner, "reissue-scope");
    const other = await create(owner, "reissue-other");
    const requests = await Promise.all(
      [viewer.email, viewer.email.toUpperCase()].map((email) =>
        auth(api.post(invites(workspace.id)), owner).send({
          email,
          role: "member",
        }),
      ),
    );
    expect(requests.map((response) => response.status).sort()).toEqual([
      201, 409,
    ]);
    const id: string = requests.find((response) => response.status === 201)
      ?.body.data.invitation.id;
    const first = await mailToken(viewer.email);
    const cooldown = await auth(
      api.post(invitation(id, "resend")),
      owner,
    ).expect(429);
    expect(Number(cooldown.headers["retry-after"])).toBeGreaterThan(0);
    await issue(owner, other.id, viewer.email);
    await pause(1050);
    await auth(api.post(invitation(id, "resend")), owner).expect(200);
    const fresh = await mailToken(viewer.email, 2);
    expect(fresh).not.toBe(first);
    await auth(api.post(invitation(id, "accept")), viewer)
      .send({ token: first })
      .expect(404);
    const race = await Promise.all([
      auth(api.post(invitation(id, "accept")), viewer).send({ token: fresh }),
      auth(api.post(invitation(id, "revoke")), owner),
    ]);
    expect(race.map((response) => response.status).sort()).toEqual([200, 409]);
    const status = await system.db.admin.query(
      "SELECT status FROM codesync.invitations WHERE id=$1",
      [id],
    );
    expect(status.rows[0]?.status).toBe(
      race[0]?.status === 200 ? "accepted" : "revoked",
    );
    const existing = (await issue(owner, workspace.id, another.email)).body.data
      .invitation.id;
    await add(workspace.id, another, "admin");
    await auth(api.post(invitation(existing, "accept")), another)
      .send({ token: await mailToken(another.email) })
      .expect(409);
    await auth(api.get(path(workspace.id)), another)
      .expect(200)
      .expect((response) => expect(response.body.data.role).toBe("admin"));
  }, 15000);

  test("stale grants are invalidated after issuer demotion or recipient exit", async () => {
    const owner = await actor("stale-owner");
    const admin = await actor("stale-admin");
    const recipient = await actor("stale-recipient");
    const leaving = await actor("stale-leaving");
    const workspace = await create(owner, "stale-scope");
    await add(workspace.id, admin, "admin");
    const first: string = (await issue(admin, workspace.id, recipient.email))
      .body.data.invitation.id;
    await auth(api.patch(member(workspace.id, admin.id)), owner)
      .send({ role: "member" })
      .expect(200);
    await auth(api.post(invitation(first, "accept")), recipient)
      .send({ token: await mailToken(recipient.email) })
      .expect(409);
    const outstanding: string = (
      await issue(owner, workspace.id, leaving.email)
    ).body.data.invitation.id;
    await add(workspace.id, leaving, "member");
    await auth(api.post(path(workspace.id) + "/leave"), leaving).expect(204);
    await auth(api.post(invitation(outstanding, "accept")), leaving)
      .send({ token: await mailToken(leaving.email) })
      .expect(409);
    const revoked = await system.db.admin.query(
      "SELECT status FROM codesync.invitations WHERE id = ANY($1::uuid[])",
      [[first, outstanding]],
    );
    expect(revoked.rows.map((row) => row.status)).toEqual([
      "revoked",
      "revoked",
    ]);
  });

  test("resend and acceptance racing have one winner", async () => {
    const owner = await actor("resend-race-owner");
    const recipient = await actor("resend-race-recipient");
    const workspace = await create(owner, "resend-race-scope");
    const id: string = (await issue(owner, workspace.id, recipient.email)).body
      .data.invitation.id;
    const oldToken = await mailToken(recipient.email);
    await pause(1050);
    const [accept, resend] = await Promise.all([
      auth(api.post(invitation(id, "accept")), recipient).send({
        token: oldToken,
      }),
      auth(api.post(invitation(id, "resend")), owner),
    ]);
    if (accept.status === 200) {
      expect(resend.status).toBe(409);
    } else {
      expect(accept.status).toBe(404);
      expect(resend.status).toBe(200);
      const fresh = await mailToken(recipient.email, 1);
      await auth(api.post(invitation(id, "accept")), recipient)
        .send({ token: fresh })
        .expect(200);
    }
    await auth(api.get(path(workspace.id)), recipient).expect(200);
  }, 10000);

  test("failed membership cleanup rolls back joins and pending grant invalidation", async () => {
    const owner = await actor("cleanup-owner");
    const target = await actor("cleanup-target");
    const workspace = await create(owner, "cleanup-scope");
    const id: string = (await issue(owner, workspace.id, target.email)).body
      .data.invitation.id;
    await add(workspace.id, target, "member");
    const team: string = (
      await auth(api.post(path(workspace.id) + "/teams"), owner)
        .send({ name: "Cleanup team" })
        .expect(201)
    ).body.data.id;
    const roster = `${path(workspace.id)}/teams/${team}/members`;
    await auth(api.post(roster), owner)
      .send({ user_id: target.id })
      .expect(201);
    await system.db.admin
      .query(`CREATE TABLE codesync.test_membership_dependency (
      workspace_id uuid, user_id uuid,
      FOREIGN KEY (workspace_id, user_id) REFERENCES codesync.workspace_members(workspace_id,user_id) ON DELETE RESTRICT
    )`);
    try {
      await system.db.admin.query(
        "INSERT INTO codesync.test_membership_dependency VALUES ($1, $2)",
        [workspace.id, target.id],
      );
      await auth(api.delete(member(workspace.id, target.id)), owner)
        .expect(409)
        .expect((response) =>
          expect(response.body.error.code).toBe("MEMBERSHIP_DEPENDENCY"),
        );
      await auth(api.get(roster), target)
        .expect(200)
        .expect((response) => expect(response.body.data.items).toHaveLength(1));
      const retained = await system.db.admin.query(
        "SELECT status FROM codesync.invitations WHERE id = $1",
        [id],
      );
      expect(retained.rows[0]?.status).toBe("pending");
    } finally {
      await system.db.admin.query(
        "DROP TABLE codesync.test_membership_dependency",
      );
    }
    await auth(api.delete(member(workspace.id, target.id)), owner).expect(204);
  });

  test("maintenance prunes expired and retained records without changing a current invitation", async () => {
    const owner = await actor("retention-owner");
    const workspace = await create(owner, "retention-scope");
    const stale: string = (
      await issue(owner, workspace.id, "stale-retention@example.test")
    ).body.data.invitation.id;
    const terminal: string = (
      await issue(owner, workspace.id, "terminal-retention@example.test")
    ).body.data.invitation.id;
    const current: string = (
      await issue(owner, workspace.id, "current-retention@example.test")
    ).body.data.invitation.id;
    await forceExpiry(stale);
    await system.db.admin.query(
      `UPDATE codesync.invitations SET status='revoked', created_at=now()-interval '40 days',
      issued_at=now()-interval '40 days', expires_at=now()-interval '37 days', resolved_at=now()-interval '38 days'
      WHERE id=$1`,
      [terminal],
    );
    const event = randomUUID();
    await system.db.admin.query(
      `INSERT INTO codesync.workspace_activity (id,workspace_id,actor_id,type,occurred_at)
      VALUES ($1,$2,$3,'workspace_updated',now()-interval '91 days')`,
      [event, workspace.id, owner.id],
    );
    const details = await auth(
      api.get(path(workspace.id) + "?include=activity"),
      owner,
    ).expect(200);
    expect(details.body.data.activity.items).not.toContainEqual(
      expect.objectContaining({ id: event }),
    );
    await system.cleanupWorkspaces();
    const retained = await system.db.admin.query(
      "SELECT id, status FROM codesync.invitations WHERE id = ANY($1::uuid[])",
      [[stale, terminal, current]],
    );
    expect(retained.rows).toHaveLength(2);
    expect(retained.rows).toEqual(
      expect.arrayContaining([
        { id: stale, status: "expired" },
        { id: current, status: "pending" },
      ]),
    );
    const pruned = await system.db.admin.query(
      "SELECT 1 FROM codesync.workspace_activity WHERE id=$1",
      [event],
    );
    expect(pruned.rowCount).toBe(0);
  });

  test("failed and uncertain SMTP preserve committed invites and bound resend", async () => {
    const owner = await actor("delivery-owner");
    const workspace = await create(owner, "delivery-scope");
    let id: string;
    system.sink.reject(true);
    try {
      const failed = await issue(
        owner,
        workspace.id,
        "failed@workspaces.example.test",
      );
      expect(failed.body.data).toMatchObject({
        invitation: { status: "pending" },
        delivery_status: "failed",
      });
      id = failed.body.data.invitation.id;
    } finally {
      system.sink.reject(false);
    }
    await auth(api.post(invitation(id, "resend")), owner).expect(429);
    system.sink.latency(1400);
    try {
      const uncertain = await issue(
        owner,
        workspace.id,
        "uncertain@workspaces.example.test",
      );
      expect(uncertain.body.data).toMatchObject({
        invitation: { status: "pending" },
        delivery_status: "unconfirmed",
      });
    } finally {
      system.sink.latency(0);
    }
    await pause(1050);
    await auth(api.post(invitation(id, "resend")), owner)
      .expect(200)
      .expect((response) =>
        expect(response.body.data.delivery_status).toBe("submitted"),
      );
    await auth(api.get(invites(workspace.id)), owner)
      .expect(200)
      .expect((response) => expect(response.body.data.items).toHaveLength(2));
  }, 10000);

  test("team permissions, normalized name, same-tenant FK, duplicate assignment and restrictive delete", async () => {
    const owner = await actor("team-owner");
    const admin = await actor("team-admin");
    const regular = await actor("team-member");
    const outside = await actor("team-outside");
    const workspace = await create(owner, "team-scope");
    const other = await create(outside, "team-other");
    await add(workspace.id, admin, "admin");
    await add(workspace.id, regular, "member");
    const newTeam = (actor: Actor, id: string, name: string) =>
      auth(api.post(path(id) + "/teams"), actor).send({ name });
    await newTeam(regular, workspace.id, "Denied").expect(403);
    const result = await newTeam(admin, workspace.id, "Café").expect(201);
    await newTeam(owner, workspace.id, "CAFE\u0301").expect(409);
    const foreignTeam: string = (
      await newTeam(outside, other.id, "CAFÉ").expect(201)
    ).body.data.id;
    const id: string = result.body.data.id;
    const team = `${path(workspace.id)}/teams/${id}`;
    await auth(api.get(team), regular).expect(200);
    await auth(
      api.get(`${path(workspace.id)}/teams/${foreignTeam}/members`),
      regular,
    ).expect(404);
    await auth(api.patch(team), regular).send({ name: "Denied" }).expect(403);
    await auth(api.patch(team), admin)
      .send({ name: "Platform", description: "<em>Plain text</em>" })
      .expect(200);
    await auth(api.patch(team), admin)
      .send({ description: null })
      .expect(200)
      .expect((response) => expect(response.body.data.description).toBeNull());
    const assign = (viewer: Actor, user: string) =>
      auth(api.post(team + "/members"), viewer).send({ user_id: user });
    await assign(admin, outside.id).expect(404);
    await assign(regular, regular.id).expect(403);
    await expect(
      system.db.admin.query(
        "INSERT INTO codesync.team_members (workspace_id,team_id,user_id) VALUES ($1,$2,$3)",
        [workspace.id, id, outside.id],
      ),
    ).rejects.toMatchObject({ code: "23503" });
    const competition = await Promise.all([
      assign(owner, regular.id),
      assign(admin, regular.id),
    ]);
    expect(competition.map((response) => response.status).sort()).toEqual([
      201, 409,
    ]);
    await auth(api.get(team + "/members"), regular)
      .expect(200)
      .expect((response) => expect(response.body.data.items).toHaveLength(1));
    await auth(api.delete(team + "/members/" + regular.id), admin).expect(204);
    await auth(api.get(path(workspace.id)), regular).expect(200);
    await assign(admin, regular.id).expect(201);
    await system.db.admin.query(
      "CREATE TABLE codesync.test_team_dependency (team_id uuid REFERENCES codesync.teams(id) ON DELETE RESTRICT)",
    );
    try {
      await system.db.admin.query(
        "INSERT INTO codesync.test_team_dependency VALUES ($1)",
        [id],
      );
      await auth(api.delete(team), admin)
        .expect(409)
        .expect((response) =>
          expect(response.body.error.code).toBe("TEAM_IN_USE"),
        );
      await auth(api.get(team + "/members"), regular)
        .expect(200)
        .expect((response) => expect(response.body.data.items).toHaveLength(1));
    } finally {
      await system.db.admin.query("DROP TABLE codesync.test_team_dependency");
    }
    await auth(api.delete(team), regular).expect(403);
    await auth(api.delete(team), admin).expect(204);
    await auth(api.get(team), owner).expect(404);
    await auth(
      api.get(`${path(other.id)}/teams/${foreignTeam}`),
      outside,
    ).expect(200);
  });

  test("cursors bind scope, filter, principal and stable list positions", async () => {
    const owner = await actor("cursor-owner");
    const admin = await actor("cursor-admin");
    const first = await create(owner, "cursor-a", "Same name");
    const second = await create(owner, "cursor-b", "Same name");
    await add(first.id, admin, "admin");
    const list = (viewer: Actor, url: string, cursor?: string) => {
      const request = auth(api.get(url), viewer);
      return cursor ? request.query({ cursor }) : request;
    };
    const workspaces = prefix + "/workspaces?limit=1";
    const page = (await list(owner, workspaces).expect(200)).body.data;
    expect(page.items).toHaveLength(1);
    await list(owner, workspaces, page.next_cursor)
      .expect(200)
      .expect((response) =>
        expect(response.body.data.items[0]?.id).not.toBe(page.items[0]?.id),
      );
    await list(admin, workspaces, page.next_cursor).expect(400);
    await list(owner, workspaces + "&q=same", page.next_cursor).expect(400);
    await list(owner, workspaces, page.next_cursor + "x").expect(400);
    const roster = (
      await list(owner, path(first.id) + "/members?limit=1").expect(200)
    ).body.data;
    await list(
      owner,
      path(second.id) + "/members?limit=1",
      roster.next_cursor,
    ).expect(400);
    await list(
      owner,
      path(first.id) + "/members?role=admin",
      roster.next_cursor,
    ).expect(400);
    for (const name of ["Alpha", "Beta", "Percent % name"])
      await auth(api.post(path(first.id) + "/teams"), owner)
        .send({ name })
        .expect(201);
    const teamPage = (
      await list(owner, path(first.id) + "/teams?limit=1").expect(200)
    ).body.data;
    await list(owner, path(first.id) + "/teams?limit=1", teamPage.next_cursor)
      .expect(200)
      .expect((response) =>
        expect(response.body.data.items[0]?.name).toBe("Beta"),
      );
    await list(owner, path(first.id) + "/teams?q=%25")
      .expect(200)
      .expect((response) =>
        expect(
          response.body.data.items.map((item: { name: string }) => item.name),
        ).toEqual(["Percent % name"]),
      );
    await issue(owner, first.id, "cursor-first@workspaces.example.test");
    await issue(owner, first.id, "cursor-second@workspaces.example.test");
    const invitePage = (
      await list(owner, invites(first.id) + "?limit=1").expect(200)
    ).body.data;
    await list(owner, invites(first.id) + "?limit=1", invitePage.next_cursor)
      .expect(200)
      .expect((response) =>
        expect(response.body.data.items[0]?.id).not.toBe(
          invitePage.items[0]?.id,
        ),
      );
    await list(owner, invites(second.id), invitePage.next_cursor).expect(400);
    const activity = (
      await list(
        owner,
        path(first.id) + "?include=activity&activity_limit=1",
      ).expect(200)
    ).body.data.activity;
    await auth(api.get(path(first.id)), owner)
      .query({
        include: "activity",
        activity_limit: 1,
        activity_cursor: activity.next_cursor,
      })
      .expect(200)
      .expect((response) =>
        expect(response.body.data.activity.items[0]?.id).not.toBe(
          activity.items[0]?.id,
        ),
      );
    await auth(api.get(path(second.id)), owner)
      .query({ include: "activity", activity_cursor: activity.next_cursor })
      .expect(400);
  }, 12000);
});
