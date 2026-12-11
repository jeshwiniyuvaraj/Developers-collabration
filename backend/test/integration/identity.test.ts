import { setTimeout as pause } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import supertest from "supertest";
import type { Response, Test } from "supertest";
import { assertRuntimeDatabase, createApp } from "../../src/app.ts";
import { migrate } from "../../src/database/migrate.ts";
import {
  opaqueSecret,
  PasswordWork,
  sessionKey,
  tokenDigest,
} from "../../src/modules/auth/auth.crypto.ts";
import { fixture } from "./support.ts";

const password = "example passphrase 123";
const nextPassword = "changed passphrase 456";
type Pair = { cookie: string; csrf: string };
let system: Awaited<ReturnType<typeof fixture>>;
let api: ReturnType<typeof supertest>;

beforeAll(async () => {
  system = await fixture();
  api = supertest(system.app);
}, 20000);
afterAll(async () => {
  await system?.close();
});

function firstCookie(response: Response): string {
  const cookies: unknown = response.headers["set-cookie"];
  if (!Array.isArray(cookies) || typeof cookies[0] !== "string")
    throw new Error("Expected session cookie.");
  return cookies[0];
}

function context(response: Response): Pair {
  const csrf: unknown = response.headers["x-csrf-token"];
  if (typeof csrf !== "string") throw new Error("Expected synchronizer token.");
  return { cookie: firstCookie(response).split(";")[0] ?? "", csrf };
}

async function bootstrap() {
  const response = await api.get("/api/v1/auth/me").expect(401);
  expect(response.body.error.code).toBe("AUTHENTICATION_REQUIRED");
  expect(response.headers["cache-control"]).toBe("no-store");
  return context(response);
}

function withSession(request: Test, session: Pair) {
  return request
    .set("Cookie", session.cookie)
    .set("X-CSRF-Token", session.csrf)
    .set("Origin", system.origin);
}

function post(route: string, session: Pair, body?: object) {
  const request = withSession(api.post(`/api/v1/auth/${route}`), session);
  return body ? request.send(body) : request;
}

function token(link: URL) {
  return new URLSearchParams(link.hash.slice(1)).get("token") ?? "";
}
function cookieId(pair: Pair) {
  return pair.cookie.split("=")[1] ?? "";
}

function register(
  email: string,
  session: Pair,
  display_name = "Taylor Example",
) {
  return post("register", session, { email, password, display_name });
}

async function verified(email: string) {
  const session = await bootstrap();
  await register(email, session);
  const link = await system.sink.link(email);
  await post("verify", session, { token: token(link) }).expect(200);
  return session;
}

describe("Module 01 through Express, PostgreSQL and SMTP", () => {
  test("migrations are reentrant and separate schema owner and runtime privileges", async () => {
    await migrate(system.db.ownerPool);
    await assertRuntimeDatabase(system.pool);
    await api.get("/health/live").expect(200);
    await api.get("/health/ready").expect(200);
    await expect(
      system.pool.query("DELETE FROM codesync.users WHERE false"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      system.pool.query("CREATE TABLE codesync.forbidden (id int)"),
    ).rejects.toMatchObject({ code: "42501" });
    const { rows } = await system.db.admin.query(
      "SELECT filename FROM codesync_migrations.applied ORDER BY filename",
    );
    expect(rows.map((row) => row.filename)).toEqual([
      "001_identity.sql",
      "002_runtime_access.sql",
      "003_workspaces.sql",
      "004_projects.sql",
      "005_tasks_and_sprints.sql",
      "006_github_repositories.sql",
      "007_pull_request_reviews.sql",
      "008_team_communication.sql",
    ]);
  });

  test("readiness rejects a missing workspace table or required column grant", async () => {
    const owner = system.db.ownerPool;
    await owner.query(
      "REVOKE UPDATE (status) ON codesync.invitations FROM codesync_app",
    );
    try {
      await api.get("/health/live").expect(200);
      await api.get("/health/ready").expect(503);
    } finally {
      await owner.query(
        "GRANT UPDATE (status) ON codesync.invitations TO codesync_app",
      );
    }
    await owner.query(
      "ALTER TABLE codesync.teams RENAME TO teams_readiness_test",
    );
    try {
      await api.get("/health/ready").expect(503);
    } finally {
      await owner.query(
        "ALTER TABLE codesync.teams_readiness_test RENAME TO teams",
      );
    }
    await api.get("/health/ready").expect(200);
  });

  test("registers once under competition and only redeems each link once", async () => {
    const one = await bootstrap();
    const two = await bootstrap();
    const email = "register@example.test";
    const results = await Promise.all([
      register(email, one),
      register("  REGISTER@example.test  ", two),
    ]);
    expect(results.map((entry) => entry.status)).toEqual([200, 200]);
    expect(results[0]?.body).toEqual(results[1]?.body);
    expect(results[0]?.headers["set-cookie"]).toBeUndefined();
    expect(results[1]?.headers["set-cookie"]).toBeUndefined();
    const link = await system.sink.link(email);
    expect(link.origin).toBe(system.origin);
    expect(link.pathname).toBe("/auth/verify");
    await post("login", one, { email, password })
      .expect(403)
      .expect((response) => {
        expect(response.body.error.code).toBe("EMAIL_VERIFICATION_REQUIRED");
      });
    await post("verify", one, { token: "invalid" }).expect(400);
    const resultsVerify = await Promise.all(
      [one, two].map((session) =>
        post("verify", session, { token: token(link) }),
      ),
    );
    expect(resultsVerify.map((entry) => entry.status).sort()).toEqual([
      200, 400,
    ]);
    const { rows } = await system.db.admin.query(
      `SELECT u.email, u.password_hash, u.verified_at, p.display_name, t.token_hash, t.used_at
       FROM codesync.users u JOIN codesync.profiles p ON p.user_id=u.id
       JOIN codesync.auth_tokens t ON t.user_id=u.id WHERE u.email=$1`,
      [email],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].password_hash).toMatch(/^\$argon2id\$/);
    expect(rows[0].display_name).toBe("Taylor Example");
    expect(rows[0].token_hash).toEqual(tokenDigest(token(link)));
    expect(rows[0].used_at).toBeInstanceOf(Date);
    expect(rows[0].verified_at).toBeInstanceOf(Date);
    expect(
      system.sink.messages.filter((entry) => entry.recipient === email),
    ).toHaveLength(1);
    expect(JSON.stringify(system.logs)).not.toContain(token(link));
    expect(JSON.stringify(system.logs)).not.toContain(email);
  });

  test("strict shapes, origin, synchronizer token and rate limits reject before mutation", async () => {
    const session = await bootstrap();
    await api
      .post("/api/v1/auth/register")
      .set("Origin", system.origin)
      .send({})
      .expect(403);
    await post("register", session, {
      email: "bad",
      password: "short",
      display_name: "x",
    }).expect(400);
    await post("register", session, {
      email: "strict@example.test",
      password,
      display_name: "Example",
      role: "admin",
    }).expect(400);
    await register("origin@example.test", session)
      .set("Origin", "https://other.example.test")
      .expect(403);
    await withSession(api.post("/api/v1/auth/register"), session)
      .set("Content-Type", "text/plain")
      .send("{}")
      .expect(400);
    await api.get("/api/v1/auth/me?key=1&key=2").expect(400);
    const limited = await createApp(
      { ...system.config, RATE_NETWORK_READS: 2 },
      system.pool,
      () => {},
    );
    try {
      const client = supertest(limited.app);
      await client.get("/api/v1/auth/me").expect(401);
      await client.get("/api/v1/auth/me").expect(401);
      await client
        .get("/api/v1/auth/me")
        .set("X-Forwarded-For", "192.0.2.2")
        .expect(429)
        .expect("Retry-After", /^[1-9][0-9]*$/);
    } finally {
      await limited.close();
    }
  });

  test("resend supersedes links, serializes issuance and recovers SMTP denial", async () => {
    const session = await bootstrap();
    const email = "resend@example.test";
    system.sink.reject(true);
    try {
      const response = await register(email, session).expect(200);
      const unknown = await post("resend-verification", session, {
        email: "unknown@example.test",
      }).expect(200);
      expect(unknown.body).toEqual(response.body);
      await expect
        .poll(() =>
          system.logs.some(
            (entry) =>
              entry.event === "mail_delivery" &&
              entry.fields?.result === "failed",
          ),
        )
        .toBe(true);
    } finally {
      system.sink.reject(false);
    }
    await pause(1050);
    await Promise.all(
      [1, 2].map(() =>
        post("resend-verification", session, { email }).expect(200),
      ),
    );
    const first = await system.sink.link(email);
    await pause(1050);
    await post("resend-verification", session, { email }).expect(200);
    const second = await system.sink.link(email, 1);
    await post("verify", session, { token: token(first) }).expect(400);
    await post("verify", session, { token: token(second) }).expect(200);
    await post("resend-verification", session, { email }).expect(200);
    expect(
      system.sink.messages.filter((entry) => entry.recipient === email),
    ).toHaveLength(2);
  });

  test("rotates login context, rejects stale CSRF, conceals peers and atomically edits own skills", async () => {
    const email = "profile@example.test";
    const anonymous = await verified(email);
    const unknown = await post("login", anonymous, {
      email: "absent@example.test",
      password,
    }).expect(401);
    const bad = await post("login", anonymous, {
      email,
      password: "incorrect but long",
    }).expect(401);
    expect(unknown.body).toEqual(bad.body);
    const login = await post("login", anonymous, { email, password }).expect(
      200,
    );
    expect(firstCookie(login)).toMatch(/HttpOnly; SameSite=Lax/);
    expect(login.body.data).not.toHaveProperty("password_hash");
    const session = context(login);
    expect(session.cookie).not.toEqual(anonymous.cookie);
    expect(session.csrf).not.toEqual(anonymous.csrf);
    await api
      .get("/api/v1/profile/me")
      .set("Cookie", anonymous.cookie)
      .expect(401);
    const patch = (updates: object) =>
      withSession(api.patch("/api/v1/profile/me"), session).send(updates);
    await patch({ bio: "Not saved", skills: ["TypeScript"], email }).expect(
      400,
    );
    await patch({ skills: ["TypeScript", "ＴＹＰＥＳＣＲＩＰＴ"] }).expect(400);
    await patch({
      avatar_url: "https://unapproved.example.test/avatar.jpg",
    }).expect(400);
    await patch({ github_url: "https://github.com:443/example-user" }).expect(
      400,
    );
    await patch({ github_url: "https://github.com.evil.test/foo" }).expect(400);
    await patch({ bio: "first" })
      .set("X-CSRF-Token", anonymous.csrf)
      .expect(403);
    const result = await patch({
      display_name: "  Taylor Dev  ",
      bio: "<script>text</script>\nsecond",
      skills: ["  TypeScript  ", "PostgreSQL"],
      github_url: "https://github.com/example-user",
      avatar_url: "https://images.example.test/avatar.png",
    }).expect(200);
    expect(result.body.data).toMatchObject({
      display_name: "Taylor Dev",
      skills: ["postgresql", "typescript"],
    });
    expect(result.body.data.bio).toContain("<script>text</script>");
    expect(result.body.data).not.toHaveProperty("email");
    await api
      .get(`/api/v1/profile/${result.body.data.user_id}`)
      .set("Cookie", session.cookie)
      .expect(404);
    await api
      .get("/api/v1/profile/00000000-0000-4000-8000-000000000000")
      .set("Cookie", session.cookie)
      .expect(404);
    await api
      .get("/api/v1/profile/bad")
      .set("Cookie", session.cookie)
      .expect(400);
    await api
      .get("/api/v1/profile/me/activity?limit=2&limit=3")
      .set("Cookie", session.cookie)
      .expect(400);
    await api
      .get("/api/v1/profile/me/activity")
      .set("Cookie", session.cookie)
      .expect(503);
    await patch({ bio: " ", skills: [] })
      .expect(200)
      .expect((response) =>
        expect(response.body.data).toMatchObject({ bio: null, skills: [] }),
      );
    await post("logout", session, { unexpected: true }).expect(400);
    await post("logout", session).expect(200);
    await api
      .get("/api/v1/profile/me")
      .set("Cookie", session.cookie)
      .expect(401);
  });

  test("checks idle and absolute deadlines independently and polling cannot renew", async () => {
    const email = "expiry@example.test";
    const anon = await verified(email);
    const live = context(
      await post("login", anon, { email, password }).expect(200),
    );
    const key = sessionKey(cookieId(live));
    await system.db.admin.query(
      "UPDATE codesync.sessions SET expire=clock_timestamp()+interval '8 minutes' WHERE sid=$1",
      [key],
    );
    const first = await api
      .get("/api/v1/auth/me")
      .set("Cookie", live.cookie)
      .expect(200);
    const second = await api
      .get("/api/v1/auth/me")
      .set("Cookie", live.cookie)
      .expect(200);
    expect(first.body.data.session.idle_expires_at).toBe(
      second.body.data.session.idle_expires_at,
    );
    await withSession(api.patch("/api/v1/profile/me"), live)
      .send({ display_name: "New name" })
      .expect(200);
    const touched = await api
      .get("/api/v1/auth/me")
      .set("Cookie", live.cookie)
      .expect(200);
    expect(
      touched.body.data.session.idle_expires_at >
        first.body.data.session.idle_expires_at,
    ).toBe(true);
    await system.db.admin.query(
      "UPDATE codesync.sessions SET expire=statement_timestamp() WHERE sid=$1",
      [key],
    );
    await api.get("/api/v1/profile/me").set("Cookie", live.cookie).expect(401);
    const fresh = context(
      await post("login", await bootstrap(), { email, password }).expect(200),
    );
    await system.db.admin.query(
      `UPDATE codesync.sessions SET sess = jsonb_set(sess::jsonb,'{absolute_expires_at}',to_jsonb(statement_timestamp()))::json WHERE sid=$1`,
      [sessionKey(cookieId(fresh))],
    );
    await api.get("/api/v1/profile/me").set("Cookie", fresh.cookie).expect(401);
  });

  test("reset is transactional, purpose-bound and revokes every session", async () => {
    const email = "reset@example.test";
    const anon = await verified(email);
    const one = context(
      await post("login", anon, { email, password }).expect(200),
    );
    const two = context(
      await post("login", await bootstrap(), { email, password }).expect(200),
    );
    await post("forgot", one, { email }).expect(200);
    const reset = await system.sink.link(email, 1);
    const resetToken = token(reset);
    await post("verify", one, { token: resetToken }).expect(400);
    await post("reset", one, {
      token: resetToken,
      new_password: nextPassword,
      confirm_password: password,
    }).expect(400);
    await system.db.admin
      .query(`CREATE FUNCTION codesync.fail_password_update() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$;
      CREATE TRIGGER simulate_password_failure BEFORE UPDATE OF password_hash ON codesync.users
      FOR EACH ROW EXECUTE FUNCTION codesync.fail_password_update()`);
    const body = {
      token: resetToken,
      new_password: nextPassword,
      confirm_password: nextPassword,
    };
    try {
      await post("reset", one, body).expect(500);
      await api.get("/api/v1/auth/me").set("Cookie", one.cookie).expect(200);
    } finally {
      await system.db.admin.query(
        "DROP TRIGGER simulate_password_failure ON codesync.users; DROP FUNCTION codesync.fail_password_update()",
      );
    }
    await post("reset", one, body)
      .expect(200)
      .expect((response) =>
        expect(firstCookie(response)).toMatch(
          /Max-Age=0|Expires=Thu, 01 Jan 1970/,
        ),
      );
    await api.get("/api/v1/profile/me").set("Cookie", one.cookie).expect(401);
    await api.get("/api/v1/profile/me").set("Cookie", two.cookie).expect(401);
    await post("reset", await bootstrap(), body).expect(400);
    await post("login", await bootstrap(), { email, password }).expect(401);
    await post("login", await bootstrap(), {
      email,
      password: nextPassword,
    }).expect(200);
  });

  test("password change preserves absolute expiry and falls back to sign-in when session persistence fails", async () => {
    const email = "change@example.test";
    const anon = await verified(email);
    const first = await post("login", anon, { email, password }).expect(200);
    const one = context(first);
    const two = context(
      await post("login", await bootstrap(), { email, password }).expect(200),
    );
    const change = {
      current_password: password,
      new_password: nextPassword,
      confirm_password: nextPassword,
    };
    await post("change-password", one, {
      ...change,
      current_password: "wrong passphrase 123",
    }).expect(403);
    const changed = await post("change-password", one, change).expect(200);
    expect(changed.body.data.reauthentication_required).toBe(false);
    const replacement = context(changed);
    const current = await api
      .get("/api/v1/auth/me")
      .set("Cookie", replacement.cookie)
      .expect(200);
    expect(current.body.data.session.absolute_expires_at).toBe(
      first.body.data.session.absolute_expires_at,
    );
    await api.get("/api/v1/auth/me").set("Cookie", one.cookie).expect(401);
    await api.get("/api/v1/auth/me").set("Cookie", two.cookie).expect(401);
    await system.db.admin
      .query(`CREATE FUNCTION codesync.fail_session_insert() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.user_id IS NOT NULL THEN RAISE EXCEPTION 'synthetic replacement failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER simulate_session_failure BEFORE INSERT ON codesync.sessions
      FOR EACH ROW EXECUTE FUNCTION codesync.fail_session_insert()`);
    try {
      const response = await post("change-password", replacement, {
        current_password: nextPassword,
        new_password: password,
        confirm_password: password,
      }).expect(200);
      expect(response.body.data.reauthentication_required).toBe(true);
      await api
        .get("/api/v1/profile/me")
        .set("Cookie", replacement.cookie)
        .expect(401);
    } finally {
      await system.db.admin.query(
        "DROP TRIGGER simulate_session_failure ON codesync.sessions; DROP FUNCTION codesync.fail_session_insert()",
      );
    }
    await post("login", await bootstrap(), { email, password }).expect(200);
  });

  test("old credential proof and a delayed touch lose races with revocation", async () => {
    const email = "race@example.test";
    const anonymous = await verified(email);
    const live = context(
      await post("login", anonymous, { email, password }).expect(200),
    );
    const initiator = await bootstrap();
    const newHash = await new PasswordWork(1).hash(nextPassword);
    const key = sessionKey(cookieId(live));
    const owner = await system.db.admin.connect();
    const lockWaiting = async (query: string) => {
      await expect
        .poll(async () => {
          const result = await system.db.admin.query(
            `SELECT count(*)::int AS count FROM pg_stat_activity
           WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE $1`,
            [query],
          );
          return result.rows[0].count;
        })
        .toBeGreaterThan(0);
    };
    try {
      await owner.query("BEGIN");
      await owner.query(
        "SELECT id FROM codesync.users WHERE email=$1 FOR NO KEY UPDATE",
        [email],
      );
      const login = post("login", initiator, { email, password }).then(
        (result) => result,
      );
      await lockWaiting("%FROM codesync.users WHERE id =%FOR NO KEY UPDATE%");
      await owner.query(
        "UPDATE codesync.users SET password_hash=$2 WHERE email=$1",
        [email, newHash],
      );
      await owner.query("COMMIT");
      expect((await login).status).toBe(401);

      await system.db.admin.query(
        "UPDATE codesync.sessions SET expire=clock_timestamp()+interval '5 minutes' WHERE sid=$1",
        [key],
      );
      await owner.query("BEGIN");
      await owner.query(
        "SELECT 1 FROM codesync.sessions WHERE sid=$1 FOR UPDATE",
        [key],
      );
      const profile = withSession(api.patch("/api/v1/profile/me"), live)
        .send({ bio: "Race update" })
        .then((result) => result);
      await lockWaiting("%UPDATE codesync.sessions%SET expire = LEAST%");
      await owner.query("DELETE FROM codesync.sessions WHERE sid=$1", [key]);
      await owner.query("COMMIT");
      expect((await profile).status).toBe(200);
      expect(
        (
          await system.db.admin.query(
            "SELECT 1 FROM codesync.sessions WHERE sid=$1",
            [key],
          )
        ).rowCount,
      ).toBe(0);
      await api
        .get("/api/v1/profile/me")
        .set("Cookie", live.cookie)
        .expect(401);
    } finally {
      await owner.query("ROLLBACK");
      owner.release();
    }
  });

  test("keeps mail acknowledgement independent of delivery and rejects expired hashes before cleanup", async () => {
    const email = "expired@example.test";
    const anonymous = await bootstrap();
    system.sink.latency(450);
    try {
      const response = await register(email, anonymous).expect(200);
      expect(response.body.data.message).toContain("If this email can receive");
      expect(
        system.sink.messages.some((entry) => entry.recipient === email),
      ).toBe(false);
      const link = await system.sink.link(email);
      await system.db.admin.query(
        `UPDATE codesync.auth_tokens SET created_at=clock_timestamp()-interval '3 days',
           expires_at=statement_timestamp()-interval '2 days' WHERE token_hash=$1`,
        [tokenDigest(token(link))],
      );
      await post("verify", anonymous, { token: token(link) }).expect(400);
      const kept = tokenDigest(opaqueSecret());
      await system.db.admin.query(
        `INSERT INTO codesync.auth_tokens(id, user_id, token_hash, purpose, created_at, expires_at)
          SELECT gen_random_uuid(), id, $2, 'verification', statement_timestamp(), statement_timestamp()+interval '1 hour'
          FROM codesync.users WHERE email=$1`,
        [email, kept],
      );
      expect((await system.cleanup()).tokens).toBeGreaterThan(0);
      expect(
        (
          await system.db.admin.query(
            "SELECT 1 FROM codesync.auth_tokens WHERE token_hash=$1",
            [kept],
          )
        ).rowCount,
      ).toBe(1);
    } finally {
      system.sink.latency(0);
    }
  });

  test("uses the session expiry index for bounded cleanup at representative fixture size", async () => {
    const db = await system.db.admin.connect();
    try {
      await db.query("BEGIN");
      await db.query(`INSERT INTO codesync.sessions(sid,sess,expire)
        SELECT lpad(to_hex(500000 + n),64,'0'), '{}'::json,
          statement_timestamp() + (n-300)*interval '1 second' FROM generate_series(1,6000) n`);
      await db.query("ANALYZE codesync.sessions");
      const plan =
        await db.query(`EXPLAIN SELECT sid FROM codesync.sessions WHERE expire<=statement_timestamp()
        ORDER BY expire LIMIT 250 FOR UPDATE SKIP LOCKED`);
      expect(JSON.stringify(plan.rows)).toContain("sessions_expire_idx");
    } finally {
      await db.query("ROLLBACK");
      db.release();
    }
  });

  test("serves 30 concurrent profile reads and writes within the local CRUD latency target", async () => {
    const email = "volume@example.test";
    const anonymous = await verified(email);
    const session = context(
      await post("login", anonymous, { email, password }).expect(200),
    );
    async function wave(makeRequest: (index: number) => Test) {
      const samples = await Promise.all(
        Array.from({ length: 30 }, async (_, index) => {
          const start = performance.now();
          await makeRequest(index).expect(200);
          return performance.now() - start;
        }),
      );
      return Math.round(samples.sort((a, b) => a - b)[28] ?? Infinity);
    }
    const read = await wave(() =>
      api.get("/api/v1/profile/me").set("Cookie", session.cookie),
    );
    const write = await wave((index) =>
      withSession(api.patch("/api/v1/profile/me"), session).send({
        bio: `Synthetic bio ${index}`,
      }),
    );
    console.log(
      `Local profile API p95 at 30 concurrent requests: read ${read} ms, write ${write} ms`,
    );
    expect(read).toBeLessThan(500);
    expect(write).toBeLessThan(500);
  });

  test("production cookies and security headers use host-only HTTPS attributes", async () => {
    const secure = await createApp(
      {
        ...system.config,
        NODE_ENV: "production",
        PUBLIC_ORIGIN: "https://codesync.example.test",
      },
      system.pool,
      () => {},
    );
    try {
      const response = await supertest(secure.app)
        .get("/api/v1/auth/me")
        .expect(401);
      const cookie = firstCookie(response);
      expect(cookie).toMatch(
        /^__Host-codesync_session=.*; Path=\/; .*HttpOnly; Secure; SameSite=Lax$/,
      );
      expect(cookie).not.toContain("Domain=");
      expect(response.headers["referrer-policy"]).toBe("no-referrer");
      expect(response.headers["content-security-policy"]).toContain(
        "img-src 'self' https://images.example.test",
      );
    } finally {
      await secure.close();
    }
  });
});
