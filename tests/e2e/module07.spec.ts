import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { PasswordWork } from "../../backend/src/modules/auth/auth.crypto.ts";
import { browserFixture, seedVerifiedAccount } from "./support.ts";

const port = 4187;
const origin = "http://127.0.0.1:" + port;
const workspace = randomUUID(),
  channel = randomUUID();
const owner = "chat-owner@browser.example.test",
  peer = "chat-peer@browser.example.test";
const password = "Synthetic chat browser password";
let fixture: Awaited<ReturnType<typeof browserFixture>>;

test.beforeAll(async () => {
  fixture = await browserFixture(port);
  const hash = await new PasswordWork(1).hash(password);
  await seedVerifiedAccount(fixture.db, "Chat Owner", owner, hash);
  await seedVerifiedAccount(fixture.db, "Chat Peer", peer, hash);
  const db = fixture.db.admin;
  await db.query(
    "INSERT INTO codesync.workspaces(id,name,name_key,slug,created_by) SELECT $1,'Chat Workspace','chat workspace','chat-workspace',id FROM codesync.users WHERE email=$2",
    [workspace, owner],
  );
  await db.query(
    "INSERT INTO codesync.workspace_members(workspace_id,user_id,role) SELECT $1,id,CASE WHEN email=$2 THEN 'owner' ELSE 'member' END FROM codesync.users WHERE email IN ($2,$3)",
    [workspace, owner, peer],
  );
  await db.query(
    `INSERT INTO codesync.channels(id,workspace_id,type,name,name_key,created_by)
    SELECT $1,$2,'workspace','Delivery channel','delivery channel',id FROM codesync.users WHERE email=$3`,
    [channel, workspace, owner],
  );
});
test.afterAll(async () => fixture?.close());

async function signIn(page: Page, email: string) {
  await page.goto(origin + "/auth");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
  await page.goto(
    origin + "/channels/" + channel + "?workspace_id=" + workspace,
  );
  await expect(
    page.getByRole("heading", { name: "Delivery channel" }),
  ).toBeVisible();
  await expect(page.getByText("Live", { exact: true })).toBeVisible();
}

test("two signed-in browsers receive live messages, edits and tombstones and recover after disconnect", async ({
  browser,
  page,
}) => {
  test.setTimeout(70000);
  const other = await browser.newContext({
    viewport: { width: 375, height: 850 },
    reducedMotion: "reduce",
  });
  try {
    const second = await other.newPage();
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await Promise.all([signIn(page, owner), signIn(second, peer)]);
    await expect(
      page.getByRole("region", { name: "Conversation", exact: true }),
    ).toHaveCSS("animation-name", "chat-panel-enter");
    await expect(
      second.getByRole("region", { name: "Conversation", exact: true }),
    ).toHaveCSS("animation-name", "none");
    const input = page.getByLabel("Message", { exact: true });
    const send = page.getByRole("button", { name: "Send", exact: true });
    const delivery: number[] = [];
    for (let index = 0; index < 30; index++) {
      const content = "Delivery sample " + String(index + 1).padStart(2, "0");
      await input.fill(content);
      const start = performance.now();
      await send.click();
      await expect(second.getByText(content, { exact: true })).toBeVisible({
        timeout: 1000,
      });
      delivery.push(performance.now() - start);
    }
    const ordered = [...delivery].sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        samples: delivery.length,
        p95_ms: Math.round(ordered[28] ?? 0),
        max_ms: Math.round(ordered.at(-1) ?? 0),
      }),
    );
    expect(ordered.at(-1)).toBeLessThan(1000);
    await page.getByLabel("Message format").selectOption("html");
    await input.fill("<script>window.executed = true</script>");
    await send.click();
    await expect(second.getByLabel("Code snippet")).toContainText(
      "<script>window.executed = true</script>",
    );
    expect(await second.locator(".chat-history script").count()).toBe(0);
    const bubble = page
      .getByRole("listitem")
      .filter({ hasText: "window.executed" });
    await bubble.getByRole("button", { name: "Edit message" }).click();
    await page
      .getByLabel("Edited message")
      .fill("<strong>edited literal code</strong>");
    await page.getByRole("button", { name: "Save edit" }).click();
    await expect(second.getByLabel("Code snippet")).toContainText(
      "<strong>edited literal code</strong>",
    );
    await page
      .getByRole("listitem")
      .filter({ hasText: "edited literal code" })
      .getByRole("button", { name: "Delete message" })
      .click();
    await page.getByRole("button", { name: "Confirm deletion" }).click();
    await expect(
      second.getByText("Message deleted", { exact: true }),
    ).toBeVisible();
    await expect(
      second.getByRole("button", { name: "Edit message" }),
    ).toHaveCount(0);
    await other.setOffline(true);
    await input.fill("Written during a disconnect");
    await send.click();
    await expect(
      page.getByText("Written during a disconnect", { exact: true }),
    ).toBeVisible();
    await other.setOffline(false);
    await second.reload();
    await expect(
      second.getByText("Written during a disconnect", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Archive channel" }).click();
    await page.getByRole("button", { name: "Confirm archive" }).click();
    await expect(
      second.getByText("This channel is archived.", { exact: true }),
    ).toBeVisible();
    await expect(
      second.getByRole("button", { name: "Send", exact: true }),
    ).toBeDisabled();
  } finally {
    await other.close();
  }
});
