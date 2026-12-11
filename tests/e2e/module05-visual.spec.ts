import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { PasswordWork } from "../../backend/src/modules/auth/auth.crypto.ts";
import { browserFixture, seedVerifiedAccount } from "./support.ts";

const port = 4180;
const origin = `http://127.0.0.1:${port}`;
const email = "repository-browser@example.test";
const password = "synthetic repository browser password";
const id = randomUUID();
const workspace = randomUUID();
const project = randomUUID();
const sha = "b".repeat(40);
const injectedText = '<script src="https://example.test/private.js"></script>';
let fixture: Awaited<ReturnType<typeof browserFixture>>;

test.beforeAll(async () => {
  fixture = await browserFixture(port);
  await seedVerifiedAccount(
    fixture.db,
    "Repository Browser",
    email,
    await new PasswordWork(1).hash(password),
  );
});

test.afterAll(async () => {
  await fixture?.close();
});

test("repository preview is inert and responsive, honors reduced motion, and clears on access loss", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(origin + "/auth");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
  let revoked = false;
  let externalRequests = 0;
  await page.route("https://example.test/**", async (route) => {
    externalRequests++;
    await route.abort();
  });
  await page.route(`**/api/v1/repositories/${id}`, async (route) => {
    await route.fulfill({
      json: {
        success: true,
        data: {
          id,
          workspace_id: workspace,
          project_id: project,
          full_name: revoked ? null : "sample/project",
          visibility: revoked ? null : "private",
          default_branch: revoked ? null : "main",
          archive_state: "active",
          freshness: {
            sync_status: revoked ? "access_revoked" : "pending",
            coverage: "pending",
            access_status: revoked ? "revoked" : "allowed",
            last_attempted_at: null,
            last_successful_sync_at: null,
            last_verified_at: null,
            retry_at: null,
          },
        },
      },
    });
  });
  await page.route(`**/api/v1/repositories/${id}/files**`, async (route) => {
    const path = new URL(route.request().url()).searchParams.get("path");
    await route.fulfill({
      json: {
        success: true,
        data: path
          ? {
              kind: "text",
              path,
              commit_sha: sha,
              text: injectedText,
              size_bytes: injectedText.length,
            }
          : {
              kind: "directory",
              path: "",
              commit_sha: sha,
              ref_cursor: "synthetic-ref-cursor",
              truncated: false,
              items: [{ name: "README.md", path: "README.md", kind: "file" }],
              next_cursor: null,
            },
      },
    });
  });
  await page.setViewportSize({ width: 375, height: 820 });
  await page.goto(
    `${origin}/repositories/${id}?workspace_id=${workspace}&project_id=${project}`,
  );
  await page.getByRole("button", { name: "README.md" }).press("Enter");
  await expect(page.getByLabel("File contents")).toHaveText(injectedText);
  await expect(page.locator(".repo-sync i")).toHaveCSS(
    "animation-name",
    "none",
  );
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 820 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }
  expect(externalRequests).toBe(0);
  revoked = true;
  await page.getByRole("button", { name: "Refresh status" }).click();
  await expect(page.getByText("Access revoked", { exact: true })).toBeVisible();
  await expect(page.getByLabel("File contents")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "sample/project" }),
  ).toHaveCount(0);
});
