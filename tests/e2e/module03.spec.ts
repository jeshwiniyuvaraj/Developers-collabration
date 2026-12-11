import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { PasswordWork } from "../../backend/src/modules/auth/auth.crypto.ts";
import { browserFixture, seedVerifiedAccount } from "./support.ts";

const origin = "http://127.0.0.1:4177";
const password = "synthetic projects browser password";
const ownerEmail = "projects-owner@browser.example.test";
const memberEmail = "projects-member@browser.example.test";
const main = randomUUID();
const other = randomUUID();
let fixture: Awaited<ReturnType<typeof browserFixture>>;

test.beforeAll(async () => {
  fixture = await browserFixture(4177);
  const hash = await new PasswordWork(1).hash(password);
  await seedVerifiedAccount(fixture.db, "Dana Owner", ownerEmail, hash);
  await seedVerifiedAccount(fixture.db, "Pat Member", memberEmail, hash);
  for (const [id, name, slug] of [
    [main, "Development Studio", "development-studio"],
    [other, "Separate Studio", "separate-studio"],
  ]) {
    await fixture.db.admin.query(
      `INSERT INTO codesync.workspaces (id, name, name_key, slug, created_by)
       SELECT $1, $2, lower($2), $3, id FROM codesync.users WHERE email = $4`,
      [id, name, slug, ownerEmail],
    );
    await fixture.db.admin.query(
      `INSERT INTO codesync.workspace_members (workspace_id, user_id, role)
       SELECT $1, id, CASE WHEN email = $2 THEN 'owner' ELSE 'member' END
       FROM codesync.users WHERE email IN ($2,$3)`,
      [id, ownerEmail, memberEmail],
    );
  }
});
test.afterAll(async () => {
  await fixture?.close();
});

async function signIn(page: Page, email = ownerEmail) {
  await page.goto(origin + "/auth");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
}
const list = (workspace: string) => `${origin}/projects?workspace=${workspace}`;

test("M03-15: mobile accessible create, desktop edit, membership, milestones and archived history", async ({
  page,
  browser,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await signIn(page);
  await page.getByRole("button", { name: "Menu" }).press("Enter");
  await page
    .getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "Projects" })
    .press("Enter");
  await page
    .getByRole("combobox", { name: "Choose workspace" })
    .selectOption(main);
  await expect(page.getByText("No visible active projects.")).toBeVisible();
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  const name = page.getByLabel("Project name");
  await name.fill("A");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(name).toBeFocused();
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await name.fill("Release Readiness");
  await page
    .getByLabel("Description (optional)")
    .fill("<sample> reviewed release");
  await page.getByLabel("Deadline (optional)").fill("2020-07-01");
  await page.getByRole("button", { name: "Save", exact: true }).press("Enter");
  await expect(
    page.getByRole("heading", { name: "Release Readiness" }),
  ).toBeVisible();
  await expect(page.getByText("Project created.")).toBeVisible();
  await expect(page.getByText("<sample> reviewed release")).toBeVisible();
  await expect(page.getByText("Progress unavailable.")).toBeVisible();
  await page.getByRole("button", { name: "Retry progress" }).press("Enter");
  await expect(page.getByText("Progress unavailable.")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(360);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("button", { name: "Edit project" }).click();
  await page.getByLabel("Status", { exact: true }).selectOption("in_progress");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Project updated.")).toBeVisible();
  const projectUrl = page.url();

  const navigation = page.getByRole("navigation", {
    name: "Project navigation",
  });
  await navigation.getByRole("link", { name: "Members" }).click();
  await page
    .getByRole("combobox", { name: "Workspace member", exact: true })
    .selectOption({ label: "Pat Member (member)" });
  await page.getByRole("button", { name: "Assign member" }).click();
  await expect(page.getByText("Project member assigned.")).toBeVisible();
  await page
    .getByRole("combobox", { name: "Change role for Pat Member" })
    .selectOption("lead");
  await page.getByRole("button", { name: "Change role: Pat Member" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Confirm" })
    .press("Enter");
  await expect(page.getByText("Project role updated.")).toBeVisible();
  await navigation.getByRole("link", { name: "Milestones" }).click();
  await page.getByRole("button", { name: "Create milestone" }).click();
  await page.getByLabel("Title", { exact: true }).fill("Ship review");
  await page.getByLabel("Due date", { exact: true }).fill("2020-08-01");
  await expect(
    page.getByText("This due date is after the project deadline."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Milestone created.")).toBeVisible();
  await expect(
    page.getByText("Ship review · 2020-08-01 · Planned · Overdue"),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Edit milestone: Ship review" })
    .click();
  await page.getByLabel("Status", { exact: true }).selectOption("completed");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Milestone updated.")).toBeVisible();
  await navigation.getByRole("link", { name: "Overview" }).click();
  const archive = page.getByRole("button", {
    name: "Archive project: Release Readiness",
  });
  await archive.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(archive).toBeFocused();
  await archive.press("Enter");
  await dialog.getByRole("button", { name: "Confirm" }).press("Enter");
  await expect(page.getByText("Archived · Read-only history")).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit project" })).toHaveCount(
    0,
  );

  const memberPage = await browser.newPage({
    viewport: { width: 768, height: 900 },
  });
  try {
    await signIn(memberPage, memberEmail);
    await memberPage.goto(projectUrl);
    await expect(
      memberPage.getByText("Archived · Read-only history"),
    ).toBeVisible();
    await memberPage
      .getByRole("navigation", { name: "Project navigation" })
      .getByRole("link", { name: "Milestones" })
      .click();
    await expect(
      memberPage.getByText("Ship review · 2020-08-01 · Completed"),
    ).toBeVisible();
    await expect(
      memberPage.getByRole("button", { name: "Create milestone" }),
    ).toHaveCount(0);
  } finally {
    await memberPage.close();
  }

  await page.getByRole("link", { name: "Back to projects" }).click();
  await page.getByLabel("Archive state").selectOption("archived");
  await page.getByLabel("Search projects").fill("readiness");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(
    page.getByRole("link", { name: "Release Readiness" }),
  ).toBeVisible();
});

test("M03-15: workspace switch discards held reads and committed mutation responses", async ({
  page,
}) => {
  await signIn(page);
  await page.goto(list(main));
  await expect(
    page.getByRole("button", { name: "Create project" }),
  ).toBeVisible();
  await page.route("**/api/v1/projects?*", async (route) => {
    if (!route.request().url().includes("q=hold")) {
      await route.continue();
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 650));
    await route.continue().catch(() => {});
  });
  const requested = page.waitForRequest(
    (request) =>
      request.url().includes("/api/v1/projects?") &&
      request.url().includes("q=hold"),
  );
  await page.getByLabel("Search projects").fill("hold");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await requested;
  await page.getByRole("button", { name: "Switch workspace" }).click();
  await page
    .getByRole("combobox", { name: "Choose workspace" })
    .selectOption(other);
  await expect(
    page.getByRole("link", { name: "Separate Studio" }),
  ).toBeVisible();
  await expect(page.getByLabel("Search projects")).toHaveValue("");
  await expect(
    page.getByRole("link", { name: "Development Studio" }),
  ).toHaveCount(0);

  let release = () => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  let committed = () => {};
  const written = new Promise<void>((resolve) => {
    committed = resolve;
  });
  await page.route("**/api/v1/projects", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    committed();
    await hold;
    await route.fulfill({ response }).catch(() => {});
  });
  try {
    await page.getByRole("button", { name: "Create project" }).click();
    await page
      .getByLabel("Project name")
      .fill("Committed in separate workspace");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await written;
    await page.getByRole("button", { name: "Switch workspace" }).click();
    await page
      .getByRole("combobox", { name: "Choose workspace" })
      .selectOption(main);
    await expect(
      page.getByRole("link", { name: "Development Studio" }),
    ).toBeVisible();
    release();
    await expect(page).toHaveURL(list(main));
    await expect(page.getByText("Committed in separate workspace")).toHaveCount(
      0,
    );
    await expect(page.getByText("Project created.")).toHaveCount(0);
  } finally {
    release();
  }
});
