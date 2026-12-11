import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import supertest from "supertest";
import type { Response, Test } from "supertest";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import {
  opaqueSecret,
  PasswordWork,
} from "../../src/modules/auth/auth.crypto.ts";
import { fixture } from "./support.ts";

const head = "a".repeat(40);
const base = "b".repeat(40);
const now = new Date().toISOString();
const password = "Synthetic review test password only";
const secret = "synthetic-review-webhook-signing-key";
const install = "301";
const repo = "401";
const api = "/api/v1";
const pr = randomUUID(),
  workspace = randomUUID(),
  project = randomUUID(),
  repoId = randomUUID(),
  installId = randomUUID();
const ownerId = randomUUID(),
  reviewerId = randomUUID(),
  strangerId = randomUUID();
type Actor = { cookie: string; csrf: string };
let system: Awaited<ReturnType<typeof fixture>>;
let http: ReturnType<typeof supertest>;
let owner: Actor, reviewer: Actor, stranger: Actor;
let folder: string, keyFile: string;
let reviewState = "APPROVED";
let providerReviewId = 9001;
let providerReviewerId = 200;
let moveOnWrite = false;
let providerUpdatedAt = now;
let providerHead = head;
let rejectComment = false;
let definitiveDenial = false;
let reviewWrites = 0,
  commentWrites = 0;
let pauseWrite: Promise<void> | undefined;

const repoPayload = {
  id: 401,
  owner: { id: 100, login: "reviewer-fixtures" },
  name: "isolated",
  visibility: "private",
  default_branch: "main",
};
const reviewPayload = () => ({
  id: providerReviewId,
  user: { id: providerReviewerId },
  state: reviewState,
  submitted_at: now,
  commit_id: head,
  body: "<script>inert review</script>",
});
function json(value: unknown, status = 200, more = false) {
  return new globalThis.Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json",
      ...(more
        ? { link: '<https://api.github.com/example?page=2>; rel="next"' }
        : {}),
    },
  });
}
function provider(original: typeof fetch): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (!["github.com", "api.github.com"].includes(url.hostname))
      return original(input, init);
    const method = init?.method ?? "GET";
    const token = new Headers(init?.headers).get("authorization");
    const path = url.pathname;
    if (path === "/login/oauth/access_token")
      return json({ access_token: "fixture-user-grant", expires_in: 28800 });
    if (path === "/user") {
      expect(token).toBe("Bearer fixture-user-grant");
      return json({ id: 200 });
    }
    if (path === "/user/installations/" + install + "/repositories") {
      expect(token).toBe("Bearer fixture-user-grant");
      return json({ repositories: [{ id: 401 }] });
    }
    if (path === "/app/installations/" + install + "/access_tokens")
      return json(
        {
          token: "fixture-installation-grant",
          expires_at: new Date(Date.now() + 3600000).toISOString(),
          permissions: {
            metadata: "read",
            contents: "read",
            pull_requests: "read",
          },
        },
        201,
      );
    const target = path.replace("/repos/reviewer-fixtures/isolated", "");
    if (!target) return json(repoPayload);
    if (target === "/pulls/1")
      return json({
        id: 701,
        number: 1,
        title: "Compare fixture",
        state: "open",
        head: { ref: "feature", sha: providerHead },
        base: { ref: "main", sha: base },
        user: { id: 100 },
        created_at: now,
        updated_at: providerUpdatedAt,
        closed_at: null,
        merged_at: null,
        changed_files: 2,
      });
    if (target === "/pulls/1/files") {
      expect(token).toBe("Bearer fixture-installation-grant");
      const first = url.searchParams.get("page") === "1";
      const files = first
        ? [
            {
              filename: "<em>one</em>.txt",
              status: "modified",
              additions: 1,
              deletions: 1,
              changes: 2,
              patch: "@@ -1 +1 @@\n-before\n+after",
            },
            ...(url.searchParams.get("per_page") !== "1"
              ? [
                  {
                    filename: "image.bin",
                    status: "added",
                    additions: 0,
                    deletions: 0,
                    changes: 0,
                  },
                ]
              : []),
          ]
        : [
            {
              filename: "image.bin",
              status: "added",
              additions: 0,
              deletions: 0,
              changes: 0,
            },
          ];
      return json(files, 200, first && files.length === 1);
    }
    if (target === "/pulls/1/reviews" && method === "POST") {
      expect(token).toBe("Bearer fixture-user-grant");
      expect(init?.body).toContain('"commit_id":"' + head + '"');
      reviewWrites++;
      await pauseWrite;
      if (definitiveDenial)
        return json({ message: "private provider details" }, 422);
      if (moveOnWrite) {
        providerHead = "d".repeat(40);
        providerUpdatedAt = new Date(Date.now() + 1000).toISOString();
      }
      return json(reviewPayload());
    }
    if (target === "/pulls/1/reviews")
      return json(reviewWrites ? [reviewPayload()] : []);
    if (target === "/pulls/1/reviews/" + providerReviewId)
      return json(reviewPayload());
    if (target === "/issues/1/comments" && method === "POST") {
      expect(token).toBe("Bearer fixture-user-grant");
      commentWrites++;
      if (rejectComment) return json({ message: "provider detail" }, 503);
      return json(
        {
          id: 9900,
          user: { id: 200 },
          created_at: now,
          issue_url:
            "https://api.github.com/repos/reviewer-fixtures/isolated/issues/1",
        },
        201,
      );
    }
    throw new Error("Unexpected URL in the isolated provider fixture");
  };
}

function context(reply: Response): Actor {
  const cookies: unknown = reply.headers["set-cookie"];
  const csrf: unknown = reply.headers["x-csrf-token"];
  if (
    !Array.isArray(cookies) ||
    typeof cookies[0] !== "string" ||
    typeof csrf !== "string"
  )
    throw new Error("Missing test session");
  return { cookie: cookies[0].split(";")[0] ?? "", csrf };
}
function signed(request: Test, actor: Actor) {
  return request
    .set("Cookie", actor.cookie)
    .set("Origin", system.origin)
    .set("X-CSRF-Token", actor.csrf);
}
async function login(user: string) {
  const anonymous = context(await http.get(api + "/auth/me").expect(401));
  return context(
    await signed(http.post(api + "/auth/login"), anonymous)
      .send({ email: user + "@example.test", password })
      .expect(200),
  );
}
const target = api + "/pulls/" + pr;
const reviewBody = {
  event: "APPROVE",
  expected_head_sha: head,
  expected_base_sha: base,
};
const writeReview = (
  key: string,
  data: typeof reviewBody & { body?: string } = reviewBody,
) =>
  signed(http.post(target + "/reviews"), reviewer)
    .set("Idempotency-Key", key)
    .send(data);
async function until(check: () => Promise<boolean>) {
  for (let attempt = 0; attempt < 75; attempt++) {
    if (await check()) return;
    await delay(80);
  }
  expect(await check()).toBe(true);
}

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "codesync-review-test-"));
  keyFile = join(folder, "test.pem");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  await writeFile(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }));
  vi.stubGlobal("fetch", provider(fetch));
  system = await fixture(undefined, {
    GITHUB_REVIEWS_ENABLED: "true",
    GITHUB_APP_ID: "321",
    GITHUB_APP_SLUG: "fixture-app",
    GITHUB_CLIENT_ID: "fixtureclient",
    GITHUB_CLIENT_SECRET: "synthetic-client-secret",
    GITHUB_PRIVATE_KEY_FILE: keyFile,
    GITHUB_WEBHOOK_SECRET: secret,
    GITHUB_REVIEW_CREDENTIAL_KEY: opaqueSecret(),
  });
  http = supertest(system.app);
  const db = system.db.admin;
  const hash = await new PasswordWork(1).hash(password);
  await db.query(
    `INSERT INTO codesync.users(id,email,password_hash,verified_at) VALUES
    ($1,'owner@example.test',$4,now()),($2,'reviewer@example.test',$4,now()),($3,'stranger@example.test',$4,now())`,
    [ownerId, reviewerId, strangerId, hash],
  );
  await db.query(
    "INSERT INTO codesync.profiles(user_id,display_name) VALUES ($1,'Workspace Owner'),($2,'Project Reviewer'),($3,'Unrelated User')",
    [ownerId, reviewerId, strangerId],
  );
  await db.query(
    "INSERT INTO codesync.workspaces(id,name,name_key,slug,created_by) VALUES ($1,'Review Fixture','review fixture','review-fixture',$2)",
    [workspace, ownerId],
  );
  await db.query(
    "INSERT INTO codesync.workspace_members(workspace_id,user_id,role) VALUES ($1,$2,'owner'),($1,$3,'member')",
    [workspace, ownerId, reviewerId],
  );
  await db.query(
    "INSERT INTO codesync.projects(id,workspace_id,name,name_key) VALUES ($1,$2,'Review Project','review project')",
    [project, workspace],
  );
  await db.query(
    "INSERT INTO codesync.project_members(workspace_id,project_id,user_id,role) VALUES ($1,$2,$3,'lead'),($1,$2,$4,'member')",
    [workspace, project, ownerId, reviewerId],
  );
  await db.query(
    "INSERT INTO codesync.github_installations(id,workspace_id,github_installation_id,github_app_id,account_github_id,account_login) VALUES ($1,$2,$3,321,100,'reviewer-fixtures')",
    [installId, workspace, install],
  );
  await db.query(
    `INSERT INTO codesync.repositories(id,workspace_id,project_id,installation_id,github_repo_id,full_name,visibility,sync_status,synced_at)
    VALUES ($1,$2,$3,$4,$5,'reviewer-fixtures/isolated','private','synced',now())`,
    [repoId, workspace, project, installId, repo],
  );
  await db.query(
    `INSERT INTO codesync.pull_requests(id,repository_id,github_pr_id,number,title,state,head_ref,base_ref,head_sha,base_sha,author_github_id,provider_created_at,provider_updated_at)
    VALUES ($1,$2,701,1,'Compare fixture','open','feature','main',$3,$4,100,now(),now())`,
    [pr, repoId, head, base],
  );
  owner = await login("owner");
  reviewer = await login("reviewer");
  stranger = await login("stranger");
}, 15000);

afterAll(async () => {
  vi.unstubAllGlobals();
  await system?.close();
  if (keyFile) await unlink(keyFile);
  if (folder) await rmdir(folder);
});

test("scoped queue and assignment enforce current membership, permission, Origin and CSRF", async () => {
  const url =
    api + "/reviews?workspace_id=" + workspace + "&project_id=" + project;
  await signed(http.get(url), stranger).expect(404);
  await signed(http.get(target + "/reviews"), stranger).expect(404);
  await signed(http.post(target + "/reviewers"), reviewer)
    .send({ reviewer_id: reviewerId })
    .expect(403);
  await http
    .post(target + "/reviewers")
    .set("Cookie", owner.cookie)
    .send({ reviewer_id: reviewerId })
    .expect(403);
  await signed(http.post(target + "/reviewers"), owner)
    .send({ reviewer_id: strangerId })
    .expect(404);
  await signed(http.post(target + "/reviewers"), owner)
    .send({ reviewer_id: reviewerId })
    .expect(201);
  await signed(http.post(target + "/reviewers"), owner)
    .send({ reviewer_id: reviewerId })
    .expect(200);
  await signed(http.get(url + "&assigned_to_me=true&q=COMPARE"), reviewer)
    .expect(200)
    .expect((reply) => {
      expect(reply.body.data.items).toMatchObject([
        {
          pull_request: { id: pr },
          assigned_reviewers: [{ reviewer_id: reviewerId }],
          review_status: "unknown",
        },
      ]);
    });
  await signed(http.get(url + "&state=open&state=merged"), reviewer).expect(
    400,
  );
  await signed(http.get(target + "/reviews"), reviewer)
    .expect(200)
    .expect((reply) => {
      expect(reply.body.data).toMatchObject({
        pull_request: { id: pr },
        actions: { review: true, assign: false },
        items: [],
      });
    });
});

test("GitHub account tying uses PKCE, rejects cross-session callbacks and stores ciphertext", async () => {
  await writeReview(randomUUID()).expect(409);
  const started = await signed(
    http.post(api + "/github/user-link"),
    reviewer,
  ).expect(200);
  const url = new URL(String(started.body.data.url));
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  const callback =
    api +
    "/github/callback?state=" +
    url.searchParams.get("state") +
    "&code=fixture-oauth-code";
  await signed(http.get(callback), owner)
    .expect(303)
    .expect("Location", "/reviews?github=failed");
  await signed(http.get(callback), reviewer)
    .expect(303)
    .expect("Location", "/reviews?github=connected");
  await signed(http.get(callback), reviewer)
    .expect(303)
    .expect("Location", "/reviews?github=failed");
  const result = await system.db.admin.query<{
    credential: Buffer;
    github_user_id: string;
  }>(
    "SELECT credential,github_user_id FROM codesync.github_user_links WHERE user_id=$1",
    [reviewerId],
  );
  expect(result.rows[0]?.github_user_id).toBe("200");
  expect(
    result.rows[0]?.credential.includes(Buffer.from("fixture-user-grant")),
  ).toBe(false);
});

test("changed-file paging binds both revisions and preserves literal paths and omitted patches", async () => {
  const first = await signed(
    http.get(target + "/files?limit=1"),
    reviewer,
  ).expect(200);
  expect(first.body.data.items).toMatchObject([
    { filename: "<em>one</em>.txt", patch_availability: "available" },
  ]);
  const next =
    target +
    "/files?limit=1&cursor=" +
    encodeURIComponent(String(first.body.data.next_cursor));
  await signed(http.get(next), reviewer)
    .expect(200)
    .expect((reply) => {
      expect(reply.body.data.items).toMatchObject([
        {
          filename: "image.bin",
          patch_availability: "omitted",
          unavailable_reason: "provider_omitted",
        },
      ]);
    });
  providerHead = "c".repeat(40);
  try {
    await signed(http.get(next), reviewer).expect(409);
    await writeReview(randomUUID()).expect(409);
    expect(reviewWrites).toBe(0);
  } finally {
    providerHead = head;
  }
});

test("concurrent identical submission dispatches once, replays after confirmation and rejects changed input", async () => {
  const key = randomUUID();
  const barrier = Promise.withResolvers<void>();
  pauseWrite = barrier.promise;
  const first = writeReview(key).then((reply) => reply);
  try {
    await until(async () => reviewWrites === 1);
    await writeReview(key)
      .expect(202)
      .expect((reply) => expect(reply.body.data.status).toBe("pending"));
  } finally {
    barrier.resolve();
    pauseWrite = undefined;
  }
  const confirmed = await first;
  expect(
    confirmed.status,
    JSON.stringify(
      system.logs.filter(
        (entry) => entry.event === "review_confirmation_deferred",
      ),
    ),
  ).toBe(201);
  expect(confirmed.body.data).toMatchObject({
    status: "confirmed",
    result: {
      provider_id: "9001",
      actor_github_id: "200",
      confirmed_state: "APPROVED",
    },
  });
  await writeReview(key).expect(200);
  await writeReview(key, {
    ...reviewBody,
    event: "APPROVE",
    body: "Different input",
  }).expect(409);
  expect(reviewWrites).toBe(1);
  await signed(http.get(target + "/reviews"), reviewer)
    .expect(200)
    .expect((reply) =>
      expect(reply.body.data.items).toMatchObject([
        { github_review_id: "9001", state: "APPROVED" },
      ]),
    );
});

test("definitive provider denial, confirmed comment and ambiguous comment retain distinct outcomes", async () => {
  definitiveDenial = true;
  const rejectedKey = randomUUID();
  try {
    await writeReview(rejectedKey).expect(422);
    await writeReview(rejectedKey).expect(422);
  } finally {
    definitiveDenial = false;
  }
  const comment = (key: string) =>
    signed(http.post(target + "/comments"), reviewer)
      .set("Idempotency-Key", key)
      .send({ body: "Separate conversation comment" });
  await comment(randomUUID()).expect(201);
  rejectComment = true;
  const key = randomUUID();
  const unknown = await comment(key).expect(202);
  expect(unknown.body.data.status).toBe("outcome_unknown");
  await comment(key).expect(202);
  await comment(randomUUID()).expect(409);
  const status = api + "/review-submissions/" + String(unknown.body.data.id);
  await signed(http.get(status), owner).expect(404);
  await signed(http.get(status), reviewer)
    .expect(200)
    .expect((reply) => expect(reply.body.data.status).toBe("outcome_unknown"));
  expect(commentWrites).toBe(2);
  expect(reviewWrites).toBe(2);
});

test("verified duplicate webhooks apply dismissal once and revocation blocks new attribution", async () => {
  reviewState = "DISMISSED";
  const payload = JSON.stringify({
    action: "dismissed",
    installation: { id: 301 },
    repository: { id: 401 },
    pull_request: { id: 701, number: 1 },
    review: { id: 9001 },
  });
  const id = randomUUID();
  const hook = (event: string, delivery: string, body: string, good = true) =>
    http
      .post(api + "/github/webhooks")
      .type("application/json")
      .set("X-GitHub-Event", event)
      .set("X-GitHub-Delivery", delivery)
      .set(
        "X-Hub-Signature-256",
        "sha256=" +
          (good
            ? createHmac("sha256", secret).update(body).digest("hex")
            : "0".repeat(64)),
      )
      .send(body);
  await hook("pull_request_review", id, payload, false).expect(401);
  await hook("pull_request_review", id, payload).expect(202);
  await hook("pull_request_review", id, payload).expect(200);
  system.startGitHubWorker();
  await until(async () =>
    Boolean(
      (
        await system.db.admin.query(
          "SELECT 1 FROM codesync.review_events WHERE pull_request_id=$1 AND state='DISMISSED'",
          [pr],
        )
      ).rowCount,
    ),
  );
  expect(
    (
      await system.db.admin.query(
        "SELECT 1 FROM codesync.review_events WHERE pull_request_id=$1 AND github_review_id=9001",
        [pr],
      )
    ).rowCount,
  ).toBe(1);
  await hook(
    "github_app_authorization",
    randomUUID(),
    JSON.stringify({ action: "revoked", sender: { id: 200 } }),
  ).expect(200);
  await writeReview(randomUUID())
    .expect(409)
    .expect((reply) =>
      expect(reply.body.error.code).toBe("GITHUB_REAUTHORIZATION_REQUIRED"),
    );
});

test("exact evidence recovers provider success after a rolled-back local confirmation", async () => {
  const db = system.db.admin;
  const started = await signed(
    http.post(api + "/github/user-link"),
    reviewer,
  ).expect(200);
  const state = new URL(String(started.body.data.url)).searchParams.get(
    "state",
  );
  await signed(
    http.get(
      api + "/github/callback?state=" + state + "&code=fixture-recovery",
    ),
    reviewer,
  )
    .expect(303)
    .expect("Location", "/reviews?github=connected");
  providerReviewId = 9002;
  reviewState = "APPROVED";
  await db.query(`CREATE FUNCTION codesync.fixture_fail_review() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.github_review_id=9002 THEN RAISE EXCEPTION 'synthetic persistence failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER fixture_fail_review BEFORE INSERT ON codesync.review_events FOR EACH ROW EXECUTE FUNCTION codesync.fixture_fail_review()`);
  const key = randomUUID();
  let id = "";
  const count = reviewWrites;
  try {
    const response = await writeReview(key).expect(202);
    expect(response.body.data.status).toBe("outcome_unknown");
    id = String(response.body.data.id);
  } finally {
    await db.query(
      "DROP TRIGGER fixture_fail_review ON codesync.review_events; DROP FUNCTION codesync.fixture_fail_review()",
    );
  }
  await until(async () =>
    Boolean(
      (
        await db.query(
          "SELECT 1 FROM codesync.review_submissions WHERE id=$1 AND status='confirmed'",
          [id],
        )
      ).rowCount,
    ),
  );
  await signed(http.get(api + "/review-submissions/" + id), reviewer)
    .expect(200)
    .expect((reply) => {
      expect(reply.body.data).toMatchObject({
        status: "confirmed",
        result: { provider_id: "9002", actor_github_id: "200" },
      });
    });
  await writeReview(key).expect(200);
  expect(reviewWrites).toBe(count + 1);
});

test("review comments preserve decisions and a moved comparison retains the confirmed earlier commit", async () => {
  const db = system.db.admin;
  const reviewComment = {
    ...reviewBody,
    event: "COMMENT",
    body: "Comment on the review, not the conversation.",
  };
  providerReviewId = 9003;
  reviewState = "COMMENTED";
  await writeReview(randomUUID(), reviewComment)
    .expect(201)
    .expect((reply) => {
      expect(reply.body.data.result).toMatchObject({
        provider_id: "9003",
        confirmed_state: "COMMENTED",
      });
    });
  await db.query(
    `INSERT INTO codesync.review_coverage(pull_request_id,head_sha,base_sha,complete)
    VALUES ($1,$2,$3,true) ON CONFLICT (pull_request_id) DO UPDATE SET
    head_sha=EXCLUDED.head_sha,base_sha=EXCLUDED.base_sha,complete=true,observed_at=statement_timestamp(),next_attempt_at=NULL`,
    [pr, head, base],
  );
  await signed(http.get(target + "/reviews"), reviewer)
    .expect(200)
    .expect((reply) =>
      expect(reply.body.data.review_status.state).toBe("approved"),
    );
  providerReviewId = 9004;
  reviewState = "CHANGES_REQUESTED";
  moveOnWrite = true;
  try {
    await writeReview(randomUUID(), {
      ...reviewBody,
      event: "REQUEST_CHANGES",
      body: "Please handle the error.",
    })
      .expect(201)
      .expect((reply) =>
        expect(reply.body.data).toMatchObject({
          revision_observation: "moved",
          result: {
            provider_id: "9004",
            confirmed_state: "CHANGES_REQUESTED",
            commit_sha: head,
          },
        }),
      );
    await signed(http.get(target + "/reviews"), reviewer)
      .expect(200)
      .expect((reply) =>
        expect(reply.body.data).toMatchObject({
          pull_request: { head_sha: "d".repeat(40) },
          review_status: { state: "unknown", reviewed_head_sha: null },
        }),
      );
  } finally {
    moveOnWrite = false;
    providerHead = head;
    await db.query(
      "UPDATE codesync.pull_requests SET head_sha=$2 WHERE id=$1",
      [pr, head],
    );
  }
});

test("archives and repository access holds prevent interactive actions and conceal private diff data", async () => {
  const db = system.db.admin;
  const count = reviewWrites;
  await db.query("UPDATE codesync.projects SET archived_at=now() WHERE id=$1", [
    project,
  ]);
  try {
    await signed(http.get(target + "/files"), reviewer).expect(409);
    await signed(http.get(target + "/reviews"), reviewer)
      .expect(200)
      .expect((reply) =>
        expect(reply.body.data).toMatchObject({
          archived: true,
          actions: {
            assign: false,
            comment: false,
            review: false,
            files: false,
          },
        }),
      );
    await writeReview(randomUUID()).expect(409);
  } finally {
    await db.query(
      "UPDATE codesync.projects SET archived_at=NULL WHERE id=$1",
      [project],
    );
  }
  await db.query(
    "UPDATE codesync.repositories SET access_status='hold' WHERE id=$1",
    [repoId],
  );
  try {
    await signed(http.get(target + "/files"), reviewer).expect(404);
    await signed(http.get(target + "/reviews"), reviewer).expect(404);
    await writeReview(randomUUID()).expect(404);
  } finally {
    await db.query(
      "UPDATE codesync.repositories SET access_status='allowed' WHERE id=$1",
      [repoId],
    );
  }
  expect(reviewWrites).toBe(count);
});

test("an unexpected provider actor cannot confirm the receipt or receive CodeSync attribution", async () => {
  providerReviewId = 9005;
  reviewState = "APPROVED";
  providerReviewerId = 201;
  try {
    await writeReview(randomUUID())
      .expect(202)
      .expect((reply) =>
        expect(reply.body.data).toMatchObject({
          status: "outcome_unknown",
          result: null,
        }),
      );
    expect(
      (
        await system.db.admin.query(
          "SELECT 1 FROM codesync.review_events WHERE github_review_id=9005 AND actor_id=$1",
          [reviewerId],
        )
      ).rowCount,
    ).toBe(0);
  } finally {
    providerReviewerId = 200;
  }
});

test("project membership removal clears the active assignment and conceals retained facts", async () => {
  await signed(
    http.delete(api + "/projects/" + project + "/members/" + reviewerId),
    owner,
  ).expect(204);
  expect(
    (
      await system.db.admin.query(
        "SELECT 1 FROM codesync.review_assignments WHERE pull_request_id=$1 AND reviewer_id=$2",
        [pr, reviewerId],
      )
    ).rowCount,
  ).toBe(0);
  await signed(http.get(target + "/reviews"), reviewer).expect(404);
  await signed(http.get(target + "/reviews"), owner)
    .expect(200)
    .expect((reply) => {
      expect(reply.body.data.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ github_review_id: "9002" }),
        ]),
      );
    });
});
