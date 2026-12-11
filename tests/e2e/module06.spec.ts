import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { PasswordWork } from "../../backend/src/modules/auth/auth.crypto.ts";
import { browserFixture, seedVerifiedAccount } from "./support.ts";

const port = 4186;
const origin = "http://127.0.0.1:" + port;
const email = "owner@review-browser.example.test";
const password = "Synthetic browser review password";
const workspace = randomUUID(),
  project = randomUUID(),
  install = randomUUID(),
  repo = randomUUID(),
  pull = randomUUID();
const head = "a".repeat(40),
  base = "b".repeat(40);
const receiptId = randomUUID();
let fixture: Awaited<ReturnType<typeof browserFixture>>;

test.beforeAll(async () => {
  fixture = await browserFixture(port);
  await seedVerifiedAccount(
    fixture.db,
    "Review Owner",
    email,
    await new PasswordWork(1).hash(password),
  );
  const db = fixture.db.admin;
  await db.query(
    "INSERT INTO codesync.workspaces(id,name,name_key,slug,created_by) SELECT $1,'Browser review workspace','browser review workspace','browser-review-workspace',id FROM codesync.users WHERE email=$2",
    [workspace, email],
  );
  await db.query(
    "INSERT INTO codesync.workspace_members(workspace_id,user_id,role) SELECT $1,id,'owner' FROM codesync.users WHERE email=$2",
    [workspace, email],
  );
  await db.query(
    "INSERT INTO codesync.projects(id,workspace_id,name,name_key) VALUES ($1,$2,'Review project','review project')",
    [project, workspace],
  );
  await db.query(
    "INSERT INTO codesync.project_members(workspace_id,project_id,user_id,role) SELECT $1,$2,id,'lead' FROM codesync.users WHERE email=$3",
    [workspace, project, email],
  );
  await db.query(
    "INSERT INTO codesync.github_installations(id,workspace_id,github_installation_id,github_app_id,account_github_id,account_login) VALUES ($1,$2,39,30,51,'review-browser')",
    [install, workspace],
  );
  await db.query(
    "INSERT INTO codesync.repositories(id,workspace_id,project_id,installation_id,github_repo_id,full_name,visibility,sync_status,synced_at) VALUES ($1,$2,$3,$4,89,'review-browser/fixtures','private','synced',now())",
    [repo, workspace, project, install],
  );
  await db.query(
    `INSERT INTO codesync.pull_requests(id,repository_id,github_pr_id,number,title,state,head_ref,base_ref,head_sha,base_sha,author_github_id,provider_created_at,provider_updated_at)
    VALUES ($1,$2,71,4,'Review literal content','open','topic','main',$3,$4,51,now(),now())`,
    [pull, repo, head, base],
  );
});
test.afterAll(async () => fixture?.close());

test("scoped review queue, keyboard assignment, inert diff, draft preservation and uncertain review", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 850 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(origin + "/auth");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
  await page.route("**/api/v1/github/user-link", async (route) =>
    route.fulfill({
      json: {
        success: true,
        data: {
          github_user_id: "321",
          expires_at: new Date(Date.now() + 3600000).toISOString(),
        },
      },
    }),
  );
  const time = new Date().toISOString();
  let revision = head;
  await page.route("**/api/v1/pulls/" + pull + "/files*", async (route) =>
    route.fulfill({
      json: {
        success: true,
        data: {
          items: [
            {
              filename: "<img src=x>.txt",
              previous_filename: null,
              status: "modified",
              additions: 1,
              deletions: 1,
              changes: 2,
              patch:
                "@@ -1 +1 @@\n-before\n+<script>window.unsafe = true</script>",
              patch_availability: "available",
              unavailable_reason: null,
            },
          ],
          next_cursor: null,
          head_sha: revision,
          base_sha: base,
          observed_at: time,
          coverage: { state: "available", reason: null },
        },
      },
    }),
  );
  await page.goto(
    origin + "/reviews?workspace_id=" + workspace + "&project_id=" + project,
  );
  await expect(
    page.getByRole("heading", { name: "Pull request reviews" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Review literal content" }).click();
  await expect(
    page.getByRole("heading", { name: "Review literal content" }),
  ).toBeVisible();
  const assign = page.getByRole("button", { name: "Assign reviewer" });
  await assign.focus();
  await expect(assign).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "Assign reviewer" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(assign).toBeFocused();
  await assign.press("Enter");
  const picker = page.getByRole("dialog", { name: "Assign reviewer" });
  await picker
    .getByLabel("Project member")
    .selectOption({ label: "Review Owner" });
  await picker.getByRole("button", { name: "Assign reviewer" }).click();
  await expect(page.getByText("Reviewer assignment saved.")).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Diff for <img src=x>.txt" }),
  ).toBeVisible();
  await expect(
    page.getByText("<script>window.unsafe = true</script>", { exact: true }),
  ).toBeVisible();
  expect(
    await page.locator(".review-patch script, .review-patch img").count(),
  ).toBe(0);
  await expect(page.getByLabel("Review body")).toBeVisible();
  await page
    .getByLabel("Review body")
    .fill("Keep the draft across a changed comparison.");
  let sent = 0;
  const keys: string[] = [];
  await page.route("**/api/v1/pulls/" + pull + "/reviews", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    sent++;
    keys.push(route.request().headers()["idempotency-key"] ?? "");
    if (sent === 1) {
      revision = "c".repeat(40);
      return route.fulfill({
        status: 409,
        json: {
          success: false,
          error: {
            code: "REVIEW_REVISION_STALE",
            message: "The comparison changed.",
          },
        },
      });
    }
    return route.fulfill({
      status: 202,
      json: {
        success: true,
        data: {
          id: receiptId,
          pull_request_id: pull,
          operation: "review",
          status: "outcome_unknown",
          created_at: time,
          updated_at: time,
          result: null,
          failure_code: null,
          revision_observation: null,
        },
      },
    });
  });
  await page.getByRole("button", { name: "Review and confirm" }).click();
  await page
    .getByRole("button", { name: "Confirm review", exact: true })
    .click();
  await expect(page.getByLabel("Review body")).toHaveValue(
    "Keep the draft across a changed comparison.",
  );
  await expect(page.getByText("The comparison changed.")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.getByRole("button", { name: "Review and confirm" }).click();
  await expect(page.getByRole("dialog")).toContainText(revision);
  await page
    .getByRole("button", { name: "Confirm review", exact: true })
    .click();
  await expect(
    page.getByText(/GitHub may have accepted this submission/),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Review and confirm" }),
  ).toBeDisabled();
  expect(sent).toBe(2);
  expect(keys[0]).not.toEqual(keys[1]);
  await page.route("**/api/v1/pulls/" + pull + "/files*", async (route) =>
    route.fulfill({
      status: 404,
      json: {
        success: false,
        error: {
          code: "REPOSITORY_RESOURCE_NOT_FOUND",
          message: "This repository resource is unavailable.",
        },
      },
    }),
  );
  await page.getByRole("button", { name: "Refresh comparison" }).click();
  await expect(
    page.getByText("This repository resource is unavailable."),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Review literal content" }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Review body")).toHaveCount(0);
});
