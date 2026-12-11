import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import supertest from "supertest";
import type { Response, Test } from "supertest";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { PasswordWork } from "../../src/modules/auth/auth.crypto.ts";
import { fixture } from "./support.ts";

const install = "9007199254740993";
const repo = "9007199254741111";
const head = "a".repeat(40);
const fileText = "<b>plain text</b>";
const fileSize = Buffer.byteLength(fileText);
const created = new Date(Date.now() - 60000).toISOString();
const password = "A synthetic repository test password";
const webhookSecret = "synthetic-module-five-webhook-key";
const prefix = "/api/v1";
const date = { date: created };
let system: Awaited<ReturnType<typeof fixture>>;
let http: ReturnType<typeof supertest>;
let dir: string;
let keyFile: string;
let owner: { cookie: string; csrf: string };
let stranger: { cookie: string; csrf: string };
let workspace: string;
let project: string;
let linked: string;
let suspended = false;
let throttleBranches = false;
let pauseRepository: (() => Promise<void>) | undefined;
let prState: "open" | "closed" = "open";
let exchanged = 0;
const sentRequests: string[] = [];

function response(body: string, status = 200) {
  return new globalThis.Response(body, {
    status,
    headers: { "content-type": "application/json" },
  });
}
function providerFetch(original: typeof fetch): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (!["github.com", "api.github.com"].includes(url.hostname))
      return original(input, init);
    sentRequests.push(url.pathname);
    const permissions = {
      metadata: "read",
      contents: "read",
      pull_requests: "read",
    };
    const repository =
      '{"id":' +
      repo +
      ',"owner":{"id":101,"login":"octotest"},"name":"sample","visibility":"private","default_branch":"main"}';
    const branch = { name: "main", commit: { sha: head } };
    const pull = {
      id: 701,
      number: 1,
      title: "Load <script> as text",
      state: prState,
      head: { ref: "main", sha: head },
      base: { ref: "main", sha: head },
      user: { id: 101 },
      created_at: created,
      updated_at: created,
      closed_at: prState === "closed" ? created : null,
      merged_at: null,
    };
    if (url.pathname === "/login/oauth/access_token") {
      exchanged++;
      return response('{"access_token":"synthetic-proof-only"}');
    }
    if (url.pathname === "/user") return response('{"id":101}');
    if (url.pathname === "/user/installations")
      return response('{"installations":[{"id":' + install + "}]}");
    if (url.pathname === "/app/installations/" + install)
      return response(
        '{"id":' +
          install +
          ',"app_id":321,"account":{"id":101,"login":"octotest","type":"User"},"repository_selection":"selected","suspended_at":' +
          (suspended ? JSON.stringify(created) : "null") +
          ',"permissions":' +
          JSON.stringify(permissions) +
          "}",
      );
    if (url.pathname === "/app/installations/" + install + "/access_tokens") {
      if (suspended) return response("{}", 403);
      if (String(init?.body).includes("repository_ids"))
        expect(String(init?.body)).toContain("[" + repo + "]");
      return response(
        JSON.stringify({
          token: "synthetic-installation-only",
          expires_at: new Date(Date.now() + 3600000).toISOString(),
          permissions,
        }),
        201,
      );
    }
    if (url.pathname === "/installation/repositories")
      return response('{"repositories":[' + repository + "]}");
    const resource = url.pathname.replace("/repos/octotest/sample", "");
    if (!resource) {
      await pauseRepository?.();
      return response(repository);
    }
    if (resource === "/branches") {
      if (throttleBranches) {
        throttleBranches = false;
        return new globalThis.Response("{}", {
          status: 429,
          headers: { "Retry-After": "1" },
        });
      }
      return response(JSON.stringify([branch]));
    }
    if (resource === "/branches/main") return response(JSON.stringify(branch));
    if (resource === "/commits")
      return response(
        JSON.stringify([
          {
            sha: head,
            author: { id: 101 },
            commit: {
              message: "Initial commit",
              author: date,
              committer: date,
            },
          },
        ]),
      );
    if (resource === "/pulls") return response(JSON.stringify([pull]));
    if (resource === "/pulls/1") return response(JSON.stringify(pull));
    if (resource === "/git/commits/" + head)
      return response(JSON.stringify({ tree: { sha: "b".repeat(40) } }));
    if (resource === "/git/trees/" + "b".repeat(40))
      return response(
        JSON.stringify({
          tree: [
            {
              path: "README.md",
              sha: "c".repeat(40),
              mode: "100644",
              size: fileSize,
            },
          ],
          truncated: false,
        }),
      );
    if (resource === "/git/blobs/" + "c".repeat(40))
      return response(
        JSON.stringify({
          encoding: "base64",
          size: fileSize,
          content: Buffer.from(fileText).toString("base64"),
        }),
      );
    throw new Error("Unexpected provider URL " + url.pathname);
  };
}
function session(reply: Response) {
  const cookies: unknown = reply.headers["set-cookie"];
  const csrf: unknown = reply.headers["x-csrf-token"];
  if (
    !Array.isArray(cookies) ||
    typeof cookies[0] !== "string" ||
    typeof csrf !== "string"
  )
    throw new Error("Expected a session");
  return { cookie: cookies[0].split(";")[0] ?? "", csrf };
}
function auth(request: Test, actor = owner) {
  return request
    .set("Cookie", actor.cookie)
    .set("X-CSRF-Token", actor.csrf)
    .set("Origin", system.origin);
}
async function seed(email: string, hash: string) {
  const id = randomUUID();
  await system.db.admin.query(
    "INSERT INTO codesync.users(id,email,password_hash,verified_at) VALUES ($1,$2,$3,now())",
    [id, email, hash],
  );
  await system.db.admin.query(
    "INSERT INTO codesync.profiles(user_id,display_name) VALUES ($1,'Repository Fixture')",
    [id],
  );
  const anonymous = session(await http.get(prefix + "/auth/me").expect(401));
  return session(
    await auth(http.post(prefix + "/auth/login"), anonymous)
      .send({ email, password })
      .expect(200),
  );
}
function delivery(event: string, id: string, data: string, signature?: string) {
  return http
    .post(prefix + "/github/webhooks")
    .type("application/json")
    .set("X-GitHub-Event", event)
    .set("X-GitHub-Delivery", id)
    .set(
      "X-Hub-Signature-256",
      signature ??
        "sha256=" +
          createHmac("sha256", webhookSecret).update(data).digest("hex"),
    )
    .send(data);
}
async function until(read: () => Promise<unknown>, expected: unknown) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await read()) === expected) return;
    await delay(100);
  }
  expect(await read()).toBe(expected);
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "codesync-github-proof-"));
  keyFile = join(dir, "test.pem");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  await writeFile(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }));
  vi.stubGlobal("fetch", providerFetch(fetch));
  system = await fixture(undefined, {
    GITHUB_APP_ID: "321",
    GITHUB_APP_SLUG: "test-app",
    GITHUB_PRIVATE_KEY_FILE: keyFile,
    GITHUB_CLIENT_ID: "TestClient",
    GITHUB_CLIENT_SECRET: "synthetic-test-secret",
    GITHUB_WEBHOOK_SECRET: webhookSecret,
  });
  http = supertest(system.app);
  const hash = await new PasswordWork(1).hash(password);
  owner = await seed("repo-owner@example.test", hash);
  stranger = await seed("repo-stranger@example.test", hash);
  workspace = String(
    (
      await auth(http.post(prefix + "/workspaces"))
        .send({ name: "Repository test", slug: "repository-test" })
        .expect(201)
    ).body.data.id,
  );
  project = String(
    (
      await auth(http.post(prefix + "/projects"))
        .send({ name: "Repository project", workspace_id: workspace })
        .expect(201)
    ).body.data.id,
  );
}, 20000);

afterAll(async () => {
  await system?.close();
  vi.unstubAllGlobals();
  if (keyFile) await unlink(keyFile);
  if (dir) await rmdir(dir);
});

test("webhook ingress rejects malformed or oversized requests and records minimal terminal receipts", async () => {
  const missing = randomUUID();
  await http
    .post(prefix + "/github/webhooks")
    .type("application/json")
    .set("X-GitHub-Event", "ping")
    .set("X-GitHub-Delivery", missing)
    .send("{}")
    .expect(401);
  const malformed = randomUUID();
  await delivery("ping", malformed, "{").expect(400);
  const oversized = randomUUID();
  await delivery(
    "ping",
    oversized,
    JSON.stringify({ message: "x".repeat(2 * 1024 * 1024) }),
  ).expect(413);
  await http
    .post(prefix + "/github/webhooks")
    .type("text/plain")
    .send("{}")
    .expect(415);

  const ping = randomUUID();
  await delivery("ping", ping, "{ \n\t }").expect(200);
  await delivery("ping", ping, '{"other":true}').expect(200);
  const ignored = randomUUID();
  await delivery("issues", ignored, '{"action":"opened"}').expect(200);
  const stored = await system.pool.query(
    `SELECT delivery_id,status,payload FROM codesync.webhook_deliveries
    WHERE delivery_id=ANY($1::uuid[])`,
    [[missing, malformed, oversized, ping, ignored]],
  );
  expect(stored.rows).toHaveLength(2);
  expect(stored.rows).toEqual(
    expect.arrayContaining([
      { delivery_id: ping, status: "processed", payload: null },
      { delivery_id: ignored, status: "ignored", payload: null },
    ]),
  );
  expect(
    system.logs.some(
      ({ event, fields }) =>
        event === "github_delivery_conflict" && fields?.delivery_id === ping,
    ),
  ).toBe(true);
});

test("a registration failure returns 503 and redelivery can register the same GUID", async () => {
  const id = randomUUID();
  await system.db.admin.query(`ALTER TABLE codesync.webhook_deliveries
    ADD CONSTRAINT delivery_test_denied CHECK (event<>'fixture_delivery')`);
  try {
    await delivery("fixture_delivery", id, "{}").expect(503);
    expect(
      (
        await system.pool.query(
          "SELECT 1 FROM codesync.webhook_deliveries WHERE delivery_id=$1",
          [id],
        )
      ).rowCount,
    ).toBe(0);
  } finally {
    await system.db.admin.query(
      "ALTER TABLE codesync.webhook_deliveries DROP CONSTRAINT delivery_test_denied",
    );
  }
  await delivery("fixture_delivery", id, "{}").expect(200);
  expect(
    (
      await system.pool.query(
        "SELECT status FROM codesync.webhook_deliveries WHERE delivery_id=$1",
        [id],
      )
    ).rows,
  ).toEqual([{ status: "ignored" }]);
});

test("verified state, selected personal installation and durable link enable scoped browsing and import", async () => {
  const scope = { workspace_id: workspace, project_id: project };
  const start = () =>
    http
      .get(prefix + "/github/connect")
      .query({ ...scope, mode: "install" })
      .set("Sec-Fetch-Mode", "cors")
      .set("Sec-Fetch-Dest", "empty");
  await start().expect(401);
  const rejected = await auth(start(), stranger).set(
    "Sec-Fetch-Site",
    "same-origin",
  );
  expect(rejected.body).toMatchObject({
    success: false,
    error: { code: "REPOSITORY_RESOURCE_NOT_FOUND" },
  });
  expect(rejected.status).toBe(404);
  await auth(start()).set("Sec-Fetch-Site", "cross-site").expect(403);
  await auth(start())
    .set("Sec-Fetch-Site", "same-origin")
    .set("Sec-Purpose", "prefetch")
    .expect(403);
  const initiated = await auth(start())
    .set("Sec-Fetch-Site", "same-origin")
    .expect(200);
  const state = new URL(
    String(initiated.body.data.authorization_url),
  ).searchParams.get("state");
  expect(state).toBeTruthy();
  const setup = await http
    .get(prefix + "/github/callback")
    .set("Cookie", owner.cookie)
    .set("Sec-Fetch-Site", "cross-site")
    .query({ state, installation_id: install, setup_action: "install" })
    .expect(303);
  const oauthUrl = new URL(String(setup.headers.location));
  expect(oauthUrl.searchParams.get("code_challenge_method")).toBe("S256");
  const oauth = () =>
    http
      .get(prefix + "/github/callback")
      .query({ state: oauthUrl.searchParams.get("state"), code: "proof" });
  await oauth().set("Cookie", stranger.cookie).expect(400);
  await oauth()
    .set("Cookie", owner.cookie)
    .expect(303)
    .expect("Location", /connection=connected/);
  await oauth().set("Cookie", owner.cookie).expect(400);
  expect(exchanged).toBe(1);
  const list = await auth(
    http.get(prefix + "/github/installations").query(scope),
  ).expect(200);
  const localInstall = String(list.body.data.items[0].id);
  await auth(
    http
      .get(prefix + "/github/installations/" + localInstall + "/repositories")
      .query(scope),
    stranger,
  ).expect(404);
  const choices = await auth(
    http
      .get(prefix + "/github/installations/" + localInstall + "/repositories")
      .query(scope),
  ).expect(200);
  expect(choices.body.data.items[0].github_repo_id).toBe(repo);
  const body = {
    ...scope,
    installation_id: localInstall,
    github_repo_id: repo,
  };
  const linkedReply = await auth(http.post(prefix + "/repositories"))
    .send(body)
    .expect(201);
  linked = String(linkedReply.body.data.id);
  expect(linkedReply.body.data.freshness.sync_status).toBe("pending");
  await auth(http.post(prefix + "/repositories"))
    .send(body)
    .expect(409);
  const detail = prefix + "/repositories/" + linked;
  const before = sentRequests.length;
  await auth(http.get(detail), stranger).expect(404);
  await auth(http.get(detail + "/files").query({ path: "../hidden" })).expect(
    400,
  );
  expect(sentRequests.length).toBe(before);
  const tree = await auth(http.get(detail + "/files")).expect(200);
  expect(tree.body.data.items[0].name).toBe("README.md");
  const content = await auth(
    http.get(detail + "/files").query({
      path: "README.md",
      commit_sha: tree.body.data.commit_sha,
      ref_cursor: tree.body.data.ref_cursor,
    }),
  ).expect(200);
  expect(content.body.data.text).toBe("<b>plain text</b>");
  throttleBranches = true;
  await auth(http.get(detail + "/branches"))
    .expect(429)
    .expect("Retry-After", "1");
  const requestsWhenLimited = sentRequests.length;
  await auth(http.get(detail + "/branches")).expect(429);
  expect(sentRequests.length).toBe(requestsWhenLimited);
  await delay(1100);
  await auth(http.get(detail + "/branches")).expect(200);
  system.startGitHubWorker();
  await until(
    async () =>
      (
        await system.pool.query(
          "SELECT sync_status FROM codesync.repositories WHERE id=$1",
          [linked],
        )
      ).rows[0]?.sync_status,
    "synced",
  );
  const commits = await auth(http.get(detail + "/commits")).expect(200);
  const pulls = await auth(http.get(detail + "/pulls")).expect(200);
  expect(commits.body.data.items).toHaveLength(1);
  expect(pulls.body.data.items).toHaveLength(1);
  const push = randomUUID();
  const pushed =
    '{"ref":"refs/heads/main","forced":false,"deleted":false,"installation":{"id":' +
    install +
    '},"repository":{"id":' +
    repo +
    "}}";
  await delivery("push", push, pushed).expect(202);
  await until(
    async () =>
      (
        await system.pool.query(
          "SELECT status FROM codesync.webhook_deliveries WHERE delivery_id=$1",
          [push],
        )
      ).rows[0]?.status,
    "processed",
  );
  expect(
    (
      await system.pool.query(
        "SELECT sha FROM codesync.commits WHERE repository_id=$1",
        [linked],
      )
    ).rows,
  ).toEqual([{ sha: head }]);
  expect(JSON.stringify(system.logs)).not.toContain(
    "synthetic-installation-only",
  );
}, 20000);

test("committed project removal conceals an in-flight repository response", async () => {
  const member = (
    await system.db.admin.query<{ id: string }>(
      "SELECT id FROM codesync.users WHERE email='repo-stranger@example.test'",
    )
  ).rows[0]?.id;
  expect(member).toBeDefined();
  await system.db.admin.query(
    `INSERT INTO codesync.workspace_members (workspace_id,user_id,role)
    VALUES ($1,$2,'member')`,
    [workspace, member],
  );
  await auth(http.post(`${prefix}/projects/${project}/members`))
    .send({ member_id: member, role: "member" })
    .expect(201);
  const route = `${prefix}/repositories/${linked}`;
  await auth(http.get(route), stranger).expect(200);

  let reached = false;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  pauseRepository = () => {
    reached = true;
    return held;
  };
  const reading = auth(http.get(route), stranger).then((result) => result);
  try {
    await until(async () => reached, true);
    await auth(
      http.delete(`${prefix}/projects/${project}/members/${member}`),
    ).expect(204);
  } finally {
    pauseRepository = undefined;
    release();
  }
  const result = await reading;
  expect(result.status).toBe(404);
  expect(result.body.error.code).toBe("REPOSITORY_RESOURCE_NOT_FOUND");
  expect(JSON.stringify(result.body)).not.toContain("octotest/sample");
}, 18000);

test("archive suppresses repository admission, worker claims and live file reads", async () => {
  const archived = await auth(http.post(prefix + "/projects"))
    .send({ name: "Archived repository project", workspace_id: workspace })
    .expect(201);
  const projectId = String(archived.body.data.id);
  await auth(http.post(`${prefix}/projects/${projectId}/archive`)).expect(200);
  const repoId = randomUUID();
  const installation = (
    await system.pool.query<{ id: string }>(
      "SELECT id FROM codesync.github_installations WHERE workspace_id=$1",
      [workspace],
    )
  ).rows[0]?.id;
  expect(installation).toBeDefined();
  await system.db.admin.query(
    `INSERT INTO codesync.repositories
    (id,workspace_id,project_id,installation_id,github_repo_id,full_name,visibility)
    VALUES ($1,$2,$3,$4,999001,'octotest/archived','private')`,
    [repoId, workspace, projectId, installation],
  );
  const requestCount = sentRequests.length;
  await auth(http.post(prefix + "/repositories"))
    .send({
      workspace_id: workspace,
      project_id: projectId,
      installation_id: installation,
      github_repo_id: repo,
    })
    .expect(409);
  await auth(http.get(`${prefix}/repositories/${repoId}/files`)).expect(409);
  await delay(1200);
  expect(sentRequests).toHaveLength(requestCount);
  expect(
    (
      await system.pool.query(
        "SELECT sync_status,last_attempted_at FROM codesync.repositories WHERE id=$1",
        [repoId],
      )
    ).rows,
  ).toEqual([{ sync_status: "pending", last_attempted_at: null }]);
});

test("signed durable deliveries deduplicate, refresh a PR and gate revocation", async () => {
  const id = randomUUID();
  const body =
    '{"action":"closed","installation":{"id":' +
    install +
    '},"repository":{"id":' +
    repo +
    '},"number":1}';
  await delivery("pull_request", id, body, "sha256=" + "0".repeat(64)).expect(
    401,
  );
  prState = "closed";
  await delivery("pull_request", id, body).expect(202);
  await delivery("pull_request", id, body).expect(200);
  await until(
    async () =>
      (
        await system.pool.query(
          "SELECT status FROM codesync.webhook_deliveries WHERE delivery_id=$1",
          [id],
        )
      ).rows[0]?.status,
    "processed",
  );
  const result = await system.pool.query(
    "SELECT state FROM codesync.pull_requests WHERE repository_id=$1",
    [linked],
  );
  expect(result.rows).toEqual([{ state: "closed" }]);
  await system.db.admin.query(
    `INSERT INTO codesync.repositories
    (id,workspace_id,project_id,installation_id,github_repo_id,full_name,visibility,sync_status,sync_next_attempt_at)
    SELECT gen_random_uuid(),workspace_id,project_id,installation_id,100000+series,
      'octotest/fixture-' || series, 'private','synced',NULL
    FROM codesync.repositories CROSS JOIN generate_series(1,100) AS series WHERE id=$1`,
    [linked],
  );
  suspended = true;
  const revoke = randomUUID();
  await delivery(
    "installation",
    revoke,
    '{"action":"suspend","installation":{"id":' + install + "}}",
  ).expect(202);
  await auth(http.get(prefix + "/repositories/" + linked + "/files")).expect(
    409,
  );
  await until(
    async () =>
      (
        await system.pool.query(
          "SELECT status FROM codesync.webhook_deliveries WHERE delivery_id=$1",
          [revoke],
        )
      ).rows[0]?.status,
    "processed",
  );
  const details = await auth(
    http.get(prefix + "/repositories/" + linked),
  ).expect(200);
  expect(details.body.data.full_name).toBeNull();
  expect(details.body.data.freshness.access_status).toBe("revoked");
  expect(
    (
      await system.pool.query(
        `SELECT count(*)::integer AS total FROM codesync.repositories
    WHERE access_status='revoked' AND project_id=$1`,
        [project],
      )
    ).rows[0],
  ).toEqual({ total: 101 });
  expect(
    (
      await system.pool.query(
        "SELECT attempt_count, failure_count FROM codesync.webhook_deliveries WHERE delivery_id=$1",
        [revoke],
      )
    ).rows[0],
  ).toEqual({ attempt_count: 2, failure_count: 0 });
}, 18000);

test("an expired delivery lease spends one attempt and an exhausted lease becomes terminal", async () => {
  const retry = randomUUID();
  const exhausted = randomUUID();
  await system.db.admin.query(
    `INSERT INTO codesync.webhook_deliveries
    (delivery_id,event,status,attempt_count,failure_count,payload_digest,lease_token,lease_expires_at)
    VALUES ($1,'push','processing',1,0,decode(repeat('00',32),'hex'),gen_random_uuid(),now()-interval '1 minute'),
      ($2,'push','processing',5,4,decode(repeat('00',32),'hex'),gen_random_uuid(),now()-interval '1 minute')`,
    [retry, exhausted],
  );
  const read = async (id: string) =>
    (
      await system.pool.query(
        `SELECT status, failure_count, lease_token,
    next_attempt_at>now() AS deferred FROM codesync.webhook_deliveries WHERE delivery_id=$1`,
        [id],
      )
    ).rows[0];
  await until(async () => (await read(exhausted))?.status, "failed");
  expect(await read(retry)).toMatchObject({
    status: "retry_scheduled",
    failure_count: 1,
    lease_token: null,
    deferred: true,
  });
  expect(await read(exhausted)).toMatchObject({
    status: "failed",
    failure_count: 5,
    lease_token: null,
  });
});
