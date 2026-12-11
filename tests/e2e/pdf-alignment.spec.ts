import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { Page, TestInfo } from "@playwright/test";
import { PasswordWork } from "../../backend/src/modules/auth/auth.crypto.ts";
import { browserFixture, seedVerifiedAccount } from "./support.ts";

const origin = "http://127.0.0.1:4178";
const workspace = randomUUID();
const team = randomUUID();
const project = randomUUID();
const email = "pdf-reference@browser.example.test";
const password = "synthetic visual parity test password";
let system: Awaited<ReturnType<typeof browserFixture>>;

test.beforeAll(async () => {
  system = await browserFixture(4178);
  await seedVerifiedAccount(
    system.db,
    "Morgan Reviewer",
    email,
    await new PasswordWork(1).hash(password),
  );
  await system.db.admin.query(
    `INSERT INTO codesync.workspaces(id, name, name_key, slug, created_by)
     SELECT $1,'Design Studio','design studio','design-studio',id FROM codesync.users WHERE email=$2`,
    [workspace, email],
  );
  await system.db.admin.query(
    `INSERT INTO codesync.workspace_members(workspace_id,user_id,role)
     SELECT $1,id,'owner' FROM codesync.users WHERE email=$2`,
    [workspace, email],
  );
  await system.db.admin.query(
    `INSERT INTO codesync.teams(id, workspace_id, name, name_key, description) VALUES
     ($1,$2,'Interface Design','interface design','Coordinate product design and accessibility.'),
     (gen_random_uuid(),$2,'Release Engineering','release engineering','Maintain reliable release workflows.'),
     (gen_random_uuid(),$2,'Quality Assurance','quality assurance','Verify critical workflows before release.')`,
    [team, workspace],
  );
  await system.db.admin.query(
    `INSERT INTO codesync.projects(id,workspace_id,name,name_key,description,deadline,status)
     VALUES ($1,$2,'Release Readiness','release readiness','Coordinate the handoff and review.',CURRENT_DATE + 14,'in_progress'),
            (gen_random_uuid(),$2,'Developer Onboarding','developer onboarding','Update setup steps.',NULL,'planned')`,
    [project, workspace],
  );
  await system.db.admin.query(
    `INSERT INTO codesync.project_members(workspace_id,project_id,user_id,role)
     SELECT $1,$2,id,'lead' FROM codesync.users WHERE email=$3`,
    [workspace, project, email],
  );
  await system.db.admin.query(
    `INSERT INTO codesync.milestones(id,project_id,title,due_date)
     VALUES (gen_random_uuid(),$1,'Review handoff',CURRENT_DATE + 7)`,
    [project],
  );
});
test.afterAll(async () => {
  await system?.close();
});

async function capture(page: Page, info: TestInfo, file: string) {
  await page.screenshot({
    path: info.outputPath(file + ".png"),
    fullPage: true,
    animations: "disabled",
  });
}

test("shared auth frame and protected navigation follow the approved PDF theme", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const [route, heading, file] of [
    ["/auth/register", "Create your account", "auth-register"],
    ["/auth/forgot", "Forgot password", "auth-recovery"],
    ["/auth/resend", "Resend verification", "auth-resend"],
    ["/auth/verify", "Verify your email", "auth-verify"],
    ["/auth/reset", "Reset your password", "auth-reset"],
    ["/auth", "Sign in", "auth-sign-in"],
  ] as const) {
    await page.goto(origin + route);
    await expect(
      page.getByRole("heading", { name: heading, exact: true }),
    ).toBeVisible();
    await expect(page.locator(".login-art img")).toBeVisible();
    await capture(page, info, file);
  }
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Morgan Reviewer" }),
  ).toBeVisible();
  await capture(page, info, "profile-overview");
  const nav = page.getByRole("navigation", { name: "Primary navigation" });
  await page.getByRole("button", { name: "Collapse sidebar" }).press("Enter");
  await expect(nav.getByRole("link", { name: "My profile" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.locator(".private-shell")).toHaveClass(/sidebar-collapsed/);
  await page.getByRole("button", { name: "Expand sidebar" }).press("Enter");
  await page.getByRole("link", { name: "Edit profile" }).click();
  await expect(
    page.getByRole("heading", { name: "Edit profile", exact: true }),
  ).toBeVisible();
  await capture(page, info, "profile-edit");
  await nav.getByRole("link", { name: "Account settings" }).click();
  await expect(
    page.getByRole("heading", { name: "Current session" }),
  ).toBeVisible();
  await capture(page, info, "profile-settings");
  await nav.getByRole("link", { name: "Workspaces" }).click();
  await expect(page.getByRole("link", { name: "Design Studio" })).toBeVisible();
  await capture(page, info, "workspace-list");
  await page.getByRole("link", { name: "Design Studio" }).click();
  await expect(
    page.getByRole("heading", { name: "Workspace activity" }),
  ).toBeVisible();
  await capture(page, info, "workspace-overview");
  const workspaceNav = page.getByRole("navigation", {
    name: "Workspace navigation",
  });
  for (const [label, heading, file] of [
    ["Members", "Workspace members", "workspace-members"],
    ["Invitations", "Invite a member", "workspace-invitations"],
    ["Settings", "Workspace settings", "workspace-settings"],
  ] as const) {
    await workspaceNav.getByRole("link", { name: label, exact: true }).click();
    await expect(
      page.getByRole("heading", { name: heading, exact: true }),
    ).toBeVisible();
    await capture(page, info, file);
  }
  await page
    .getByRole("navigation", { name: "Workspace navigation" })
    .getByRole("link", { name: "Teams" })
    .click();
  await expect(
    page.getByRole("link", { name: "Quality Assurance" }),
  ).toBeVisible();
  await capture(page, info, "team-cards");
  const search = page.getByRole("searchbox", { name: "Search teams" });
  await search.fill("Interface");
  await expect(page).toHaveURL(/q=Interface/);
  await expect(search).toBeFocused();
  await expect(
    page.getByRole("link", { name: "Quality Assurance" }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "Interface Design" }).click();
  await expect(
    page.getByRole("heading", { name: "Interface Design" }),
  ).toBeVisible();
  await capture(page, info, "team-detail");
  await page
    .getByRole("navigation", { name: "Workspace navigation" })
    .getByRole("link", { name: "Projects" })
    .click();
  await expect(page.getByRole("table", { name: "Projects" })).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Deadline" }),
  ).toBeVisible();
  await capture(page, info, "project-table");
  await page.getByRole("link", { name: "Release Readiness" }).click();
  await expect(
    page
      .getByRole("region", { name: "Milestone overview" })
      .getByText("Review handoff"),
  ).toBeVisible();
  await capture(page, info, "project-overview");
  const projectNav = page.getByRole("navigation", {
    name: "Project navigation",
  });
  await projectNav.getByRole("link", { name: "Members", exact: true }).click();
  await expect(
    page
      .getByRole("region", { name: "Project members" })
      .getByText("Project Lead"),
  ).toBeVisible();
  await capture(page, info, "project-members");
  await projectNav
    .getByRole("link", { name: "Milestones", exact: true })
    .click();
  await expect(page.getByText(/Review handoff/)).toBeVisible();
  await capture(page, info, "project-milestones");

  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByRole("link", { name: "Back to projects" }).click();
  await expect(page.getByRole("table", { name: "Projects" })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(360);
  await capture(page, info, "projects-mobile");
  await page.getByRole("button", { name: "Menu", exact: true }).press("Enter");
  await expect(nav.getByRole("link", { name: "My profile" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Menu", exact: true }),
  ).toBeFocused();
});
