import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { PasswordWork } from "../../backend/src/modules/auth/auth.crypto.ts";
import { browserFixture, seedVerifiedAccount } from "./support.ts";

const password = "workspace browser test passphrase";
const origin = "http://127.0.0.1:4176";
let system: Awaited<ReturnType<typeof browserFixture>>;
let hash: string;

test.beforeAll(async () => {
  system = await browserFixture(4176);
  hash = await new PasswordWork(1).hash(password);
});
test.afterAll(async () => {
  await system?.close();
});

async function seed(name: string, email: string) {
  await seedVerifiedAccount(system.db, name, email, hash);
}
async function signIn(page: Page, email: string) {
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}
async function createWorkspace(page: Page, name: string, slug: string) {
  await page.getByLabel("Workspace name").fill(name);
  await page.getByLabel("Workspace slug").fill(slug);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  return new URL(page.url()).pathname;
}

test("workspace setup, verified invite, team roster, switching and scoped removal", async ({
  page,
  browser,
}) => {
  const adminEmail = "workspace-owner@browser.example.test";
  const memberEmail = "workspace-member@browser.example.test";
  await seed("Ada Owner", adminEmail);
  await seed("Robin Member", memberEmail);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(origin + "/workspaces");
  await signIn(page, adminEmail);
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
  await page.getByRole("button", { name: "Menu", exact: true }).press("Enter");
  await expect(
    page.getByRole("link", { name: "My profile", exact: true }),
  ).toBeFocused();
  await page.getByRole("link", { name: "Workspaces", exact: true }).click();
  await expect(
    page.getByText("You do not belong to a workspace yet."),
  ).toBeVisible();
  const original = await createWorkspace(
    page,
    "Teal Planning",
    "teal-planning",
  );
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  const slug = page.getByLabel("Workspace slug");
  await slug.fill("TEAL-Planning");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Workspace settings saved.")).toBeVisible();
  await expect(slug).toHaveValue("teal-planning");
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(360);
  await page.getByRole("link", { name: "Invitations" }).click();
  await page.getByLabel("Email address").fill(memberEmail);
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByText("Email submitted for delivery.")).toBeVisible();
  const invitation = await system.sink.link(memberEmail);

  const memberContext = await browser.newContext();
  try {
    const member = await memberContext.newPage();
    await member.goto(invitation.href);
    await expect(member).toHaveURL(origin + invitation.pathname);
    await expect(
      member.getByRole("heading", { name: "Sign in" }),
    ).toBeVisible();
    await expect(member.getByText("Teal Planning")).toHaveCount(0);
    await signIn(member, memberEmail);
    await expect(
      member.getByRole("heading", { name: "Workspace invitation" }),
    ).toBeVisible();
    await expect(member.getByText("Teal Planning")).toHaveCount(0);
    await member
      .getByRole("button", { name: "Accept invitation" })
      .press("Enter");
    await expect(member).toHaveURL(origin + original);
    await expect(member.getByText("teal-planning · Member")).toBeVisible();
    await expect(member.getByRole("link", { name: "Invitations" })).toHaveCount(
      0,
    );
    await expect(member.getByText("Workspace activity")).toHaveCount(0);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole("link", { name: "Teams", exact: true }).click();
    await page.getByLabel("Team name").fill("Interface Design");
    await page
      .getByLabel("Description")
      .fill("A team for the public interface.");
    await page.getByRole("button", { name: "Create team" }).click();
    await expect(
      page.getByRole("heading", { name: "Interface Design" }),
    ).toBeVisible();
    await page
      .getByLabel("Workspace member", { exact: true })
      .selectOption({ label: "Robin Member (Member)" });
    await page.getByRole("button", { name: "Add to team" }).click();
    await expect(page.getByText("Team member added.")).toBeVisible();
    await member
      .getByRole("navigation", { name: "Workspace navigation" })
      .getByRole("link", { name: "Teams" })
      .click();
    await member.getByRole("link", { name: "Interface Design" }).click();
    await expect(
      member.getByText("Robin Member", { exact: true }).last(),
    ).toBeVisible();
    await expect(
      member.getByRole("button", { name: "Add to team" }),
    ).toHaveCount(0);

    await page.getByRole("link", { name: "Workspaces", exact: true }).click();
    const second = await createWorkspace(
      page,
      "Separate Workspace",
      "separate-workspace",
    );
    await page.getByRole("button", { name: "Switch workspace" }).click();
    await page
      .getByRole("combobox", { name: "Choose workspace" })
      .selectOption(original.split("/").at(-1)!);
    await expect(page).toHaveURL(origin + original);
    await expect(
      page.getByText("Team member added", { exact: true }),
    ).toBeVisible();
    await page
      .getByRole("navigation", { name: "Workspace navigation" })
      .getByRole("link", { name: "Members" })
      .click();
    const remove = page.getByRole("button", {
      name: "Remove member: Robin Member",
    });
    await remove.press("Enter");
    const dialog = page.getByRole("dialog", {
      name: "Remove member: Robin Member",
    });
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(remove).toBeFocused();
    await remove.press("Enter");
    await dialog.getByRole("button", { name: "Confirm" }).click();
    await expect(page.getByText("Workspace member removed.")).toBeVisible();
    await member.reload();
    await expect(member.getByRole("alert")).toHaveText(
      "This resource is unavailable.",
    );
    await member.getByRole("link", { name: "Back to workspaces" }).click();
    await expect(
      member.getByRole("heading", { name: "Workspaces", exact: true }),
    ).toBeVisible();
    await expect(
      member.getByText("You do not belong to a workspace yet."),
    ).toBeVisible();
    await page.goto(origin + second + "/settings");
    await page.getByRole("button", { name: "Leave workspace" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Confirm" })
      .click();
    await expect(page.getByRole("alert")).toHaveText(
      "The workspace must keep at least one Owner.",
    );
  } finally {
    await memberContext.close();
  }
});

test("a delayed response from a former scope cannot populate the selected workspace", async ({
  page,
}) => {
  const email = "scope-switch@browser.example.test";
  await seed("Scope Switch", email);
  await page.goto(origin + "/auth");
  await signIn(page, email);
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
  await page.getByRole("link", { name: "Workspaces", exact: true }).click();
  const oldPath = await createWorkspace(page, "Former Scope", "former-scope");
  await page.getByRole("link", { name: "Workspaces", exact: true }).click();
  const nextPath = await createWorkspace(
    page,
    "Selected Scope",
    "selected-scope",
  );
  const release = Promise.withResolvers<void>();
  const intercepted = Promise.withResolvers<void>();
  await page.route(
    (url) =>
      url.pathname === `/api/v1${oldPath}` && url.searchParams.has("include"),
    async (route) => {
      intercepted.resolve();
      await release.promise;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          data: {
            id: oldPath.split("/").at(-1),
            name: "Former Scope",
            slug: "former-scope",
            role: "owner",
            activity: {
              items: [
                {
                  id: randomUUID(),
                  type: "workspace_updated",
                  actor_id: randomUUID(),
                  target_id: null,
                  occurred_at: new Date().toISOString(),
                  summary: "Former scope response",
                },
              ],
              next_cursor: null,
            },
          },
        }),
      });
    },
  );
  try {
    await page.getByRole("button", { name: "Switch workspace" }).click();
    await page
      .getByRole("combobox", { name: "Choose workspace" })
      .selectOption(oldPath.split("/").at(-1)!);
    await intercepted.promise;
    await page.getByRole("button", { name: "Switch workspace" }).click();
    await page
      .getByRole("combobox", { name: "Choose workspace" })
      .selectOption(nextPath.split("/").at(-1)!);
    await expect(
      page.getByRole("heading", { name: "Selected Scope" }),
    ).toBeVisible();
    release.resolve();
    await expect(
      page.getByText("Workspace created", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Former scope response")).toHaveCount(0);
  } finally {
    release.resolve();
  }
});

test("reading an invitation does not join the workspace and decline closes it", async ({
  page,
  browser,
}) => {
  const ownerEmail = "decline-owner@browser.example.test";
  const personEmail = "decline-recipient@browser.example.test";
  await seed("Decline Owner", ownerEmail);
  await seed("Decline Recipient", personEmail);
  await page.goto(origin + "/auth");
  await signIn(page, ownerEmail);
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
  await page.getByRole("link", { name: "Workspaces", exact: true }).click();
  await createWorkspace(page, "Decline Workspace", "decline-workspace");
  await page.getByRole("link", { name: "Invitations" }).click();
  await page.getByLabel("Email address").fill(personEmail);
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByText("Email submitted for delivery.")).toBeVisible();
  const link = await system.sink.link(personEmail);
  const recipient = await browser.newContext();
  try {
    const guest = await recipient.newPage();
    await guest.goto(`${link.origin}${link.pathname}?token=invalid`);
    await expect(guest).toHaveURL(link.origin + link.pathname);
    await expect(
      guest.getByRole("heading", { name: "Workspace invitation" }),
    ).toBeVisible();
    await expect(
      guest.getByRole("button", { name: "Accept invitation" }),
    ).toHaveCount(0);
    await guest.goto(link.href);
    await signIn(guest, personEmail);
    await expect(
      guest.getByRole("heading", { name: "Workspace invitation" }),
    ).toBeVisible();
    await expect(guest.getByText("Decline Workspace")).toHaveCount(0);
    await expect(page.getByText(personEmail, { exact: true })).toBeVisible();
    await guest
      .getByRole("button", { name: "Decline invitation" })
      .press("Enter");
    await expect(guest.getByText("Invitation declined.")).toBeVisible();
    await guest.getByRole("link", { name: "Go to workspaces" }).click();
    await expect(
      guest.getByText("You do not belong to a workspace yet."),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByText("There are no pending invitations."),
    ).toBeVisible();
  } finally {
    await recipient.close();
  }
});
