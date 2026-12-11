import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { PasswordWork } from "../../backend/src/modules/auth/auth.crypto.ts";
import { browserFixture, seedVerifiedAccount } from "./support.ts";

const origin = "http://127.0.0.1:4179";
const email = "repository-owner@browser.example.test";
const password = "Synthetic repository browser verification password";
const workspace = randomUUID(),
  project = randomUUID(),
  repo = randomUUID(),
  install = randomUUID();
const scope = "?workspace_id=" + workspace + "&project_id=" + project;
let fixture: Awaited<ReturnType<typeof browserFixture>>;
let dir: string;
let key: string;

test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "codesync-github-browser-"));
  key = join(dir, "app.pem");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  await writeFile(key, privateKey.export({ type: "pkcs8", format: "pem" }));
  fixture = await browserFixture(4179, {
    GITHUB_APP_ID: "33",
    GITHUB_APP_SLUG: "test-app",
    GITHUB_CLIENT_ID: "TestClient",
    GITHUB_CLIENT_SECRET: "synthetic-test-secret",
    GITHUB_PRIVATE_KEY_FILE: key,
    GITHUB_WEBHOOK_SECRET: "synthetic-browser-github-webhook-secret",
  });
  await seedVerifiedAccount(
    fixture.db,
    "Repository owner",
    email,
    await new PasswordWork(1).hash(password),
  );
  const db = fixture.db.admin;
  await db.query(
    "INSERT INTO codesync.workspaces(id,name,name_key,slug,created_by) SELECT $1,'Repositories workspace','repositories workspace','repositories-workspace',id FROM codesync.users WHERE email=$2",
    [workspace, email],
  );
  await db.query(
    "INSERT INTO codesync.workspace_members(workspace_id,user_id,role) SELECT $1,id,'owner' FROM codesync.users WHERE email=$2",
    [workspace, email],
  );
  await db.query(
    "INSERT INTO codesync.projects(id,workspace_id,name,name_key) VALUES ($1,$2,'Delivery project','delivery project')",
    [project, workspace],
  );
  await db.query(
    "INSERT INTO codesync.github_installations(id,workspace_id,github_installation_id,github_app_id,account_github_id,account_login,access_status) VALUES ($1,$2,41,33,51,'fixture-only','revoked')",
    [install, workspace],
  );
  await db.query(
    "INSERT INTO codesync.repositories(id,workspace_id,project_id,installation_id,github_repo_id,full_name,visibility) VALUES ($1,$2,$3,$4,99,'fixture-only/private-source','private')",
    [repo, workspace, project, install],
  );
});

test.afterAll(async () => {
  await fixture?.close();
  if (key) await unlink(key);
  if (dir) await rmdir(dir);
});

async function signIn(page: Page) {
  await page.goto(origin + "/auth");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
}

test("keyboard picker, browser CSRF-protected connect and no revoked private fields", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 850 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page);
  await page.goto(origin + "/repositories" + scope);
  await expect(
    page.getByRole("heading", { name: "Repositories" }),
  ).toBeVisible();
  await expect(page.getByText("fixture-only/private-source")).toHaveCount(0);
  const link = page.getByRole("button", {
    name: "Link repository",
    exact: true,
  });
  await link.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "Link a GitHub repository" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(link).toBeFocused();
  await link.press("Enter");
  await page.route(
    "https://github.com/apps/test-app/installations/new?*",
    async (route) => {
      expect(new URL(route.request().url()).searchParams.get("state")).toMatch(
        /^[A-Za-z0-9_-]{43}$/,
      );
      await route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<h1>Isolated GitHub navigation fixture</h1>",
      });
    },
  );
  const connect = page.waitForResponse((response) =>
    response.url().includes("/api/v1/github/connect"),
  );
  await page.getByRole("button", { name: "Install GitHub App" }).click();
  expect((await connect).status()).toBe(200);
  await expect(
    page.getByRole("heading", { name: "Isolated GitHub navigation fixture" }),
  ).toBeVisible();
  await page.goto(origin + "/repositories/" + repo + scope);
  await expect(
    page.getByText("GitHub access is unavailable.", { exact: false }),
  ).toBeVisible();
  await expect(page.getByText("fixture-only/private-source")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Files", exact: true }),
  ).toHaveCount(0);
});
