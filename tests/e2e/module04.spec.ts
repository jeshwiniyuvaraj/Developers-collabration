import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { PasswordWork } from "../../backend/src/modules/auth/auth.crypto.ts";
import { browserFixture, seedVerifiedAccount } from "./support.ts";

const origin = "http://127.0.0.1:4178";
const email = "sprint-owner@browser.example.test";
const password = "synthetic Kanban browser verification password";
const main = { workspace: randomUUID(), project: randomUUID() };
const other = { workspace: randomUUID(), project: randomUUID() };
const privateTask = randomUUID();
let fixture: Awaited<ReturnType<typeof browserFixture>>;
const board = ({ workspace, project }: typeof main) =>
  `${origin}/tasks?workspace=${workspace}&project=${project}`;

test.beforeAll(async () => {
  fixture = await browserFixture(4178);
  await seedVerifiedAccount(
    fixture.db,
    "Board Owner",
    email,
    await new PasswordWork(1).hash(password),
  );
  for (const [scope, name, slug] of [
    [main, "Task workspace", "task-workspace"],
    [other, "Other workspace", "other-workspace"],
  ] as const) {
    await fixture.db.admin.query(
      "INSERT INTO codesync.workspaces(id,name,name_key,slug,created_by) SELECT $1,$2,lower($2),$3,id FROM codesync.users WHERE email=$4",
      [scope.workspace, name, slug, email],
    );
    await fixture.db.admin.query(
      "INSERT INTO codesync.workspace_members(workspace_id,user_id,role) SELECT $1,id,'owner' FROM codesync.users WHERE email=$2",
      [scope.workspace, email],
    );
    await fixture.db.admin.query(
      "INSERT INTO codesync.projects(id,workspace_id,name,name_key) VALUES ($1,$2,$3,lower($3))",
      [scope.project, scope.workspace, name + " project"],
    );
    await fixture.db.admin.query(
      `INSERT INTO codesync.project_members(project_id,workspace_id,user_id,role)
      SELECT $1,$2,id,'lead' FROM codesync.users WHERE email=$3`,
      [scope.project, scope.workspace, email],
    );
  }
  await fixture.db.admin.query(
    `INSERT INTO codesync.tasks(id,project_id,created_by,title,title_key,position,status)
    SELECT $1,$2,id,'Private handoff','private handoff',1024,'todo' FROM codesync.users WHERE email=$3`,
    [privateTask, other.project, email],
  );
});

test.afterAll(async () => {
  await fixture?.close();
});

async function signIn(page: Page) {
  await page.goto(origin + "/auth");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
}

test("keyboard task move, scope safety, pointer drag and stale conflict recovery", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 850 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page);
  await page.goto(board(main));
  await page.getByRole("button", { name: "New task" }).press("Enter");
  await page.getByLabel("Title", { exact: true }).fill("a");
  await page
    .getByRole("button", { name: "Create task", exact: true })
    .press("Enter");
  await expect(page.getByRole("alert")).toContainText("2–150");
  await page.getByLabel("Title", { exact: true }).fill("Publish draft");
  await page.getByLabel("Due date").fill("2020-01-01");
  await page
    .getByRole("button", { name: "Create task", exact: true })
    .press("Enter");
  const backlog = page.getByRole("region", { name: "Backlog", exact: true });
  await expect(
    backlog.getByRole("link", { name: "Publish draft" }),
  ).toBeVisible();
  await expect(backlog.getByText("Overdue")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(375);
  await expect(backlog.locator(".task-card")).toHaveCSS(
    "animation-name",
    "none",
  );
  await backlog.getByText("Move Publish draft", { exact: true }).press("Enter");
  await backlog.getByLabel("Destination status").selectOption("todo");
  await backlog
    .getByRole("button", { name: "Move task", exact: true })
    .press("Enter");
  const todo = page.getByRole("region", { name: "Todo", exact: true });
  const task = todo.getByRole("link", { name: "Publish draft" });
  await expect(task).toBeFocused();
  const href = await task.getAttribute("href");
  const taskId = href?.split("?")[0]?.split("/").at(-1);
  if (!taskId) throw new Error("Expected an authorized task link");
  const status = await page.evaluate(async (id) => {
    const me = await fetch("/api/v1/auth/me");
    const response = await fetch("/api/v1/tasks/" + id, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        "X-CSRF-Token": me.headers.get("X-CSRF-Token") ?? "",
      },
      body: JSON.stringify({ version: 2, description: "Concurrent update" }),
    });
    return response.status;
  }, taskId);
  expect(status).toBe(200);
  await todo.getByText("Move Publish draft", { exact: true }).press("Enter");
  await todo.getByLabel("Destination status").selectOption("done");
  await todo
    .getByRole("button", { name: "Move task", exact: true })
    .press("Enter");
  await expect(page.getByRole("alert")).toContainText("This task changed");
  await expect(task).toBeVisible();
  await page
    .getByRole("button", { name: "Retry move with current task version" })
    .press("Enter");
  const done = page.getByRole("region", { name: "Done", exact: true });
  await expect(done.getByRole("link", { name: "Publish draft" })).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 900 });
  await done
    .locator(".task-card")
    .dragTo(page.getByRole("region", { name: "In Progress", exact: true }));
  await expect(
    page
      .getByRole("region", { name: "In Progress", exact: true })
      .getByRole("link", { name: "Publish draft" }),
  ).toBeVisible();
  await page.getByLabel("Search task titles").fill("not a match");
  await expect(page.getByRole("link", { name: "Publish draft" })).toHaveCount(
    0,
  );
  await expect(page).toHaveURL(/q=not\+a\+match/);
  let finish = () => {};
  const hold = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let captured = () => {};
  const read = new Promise<void>((resolve) => {
    captured = resolve;
  });
  await page.route("**/api/v1/tasks?*", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    if (
      query.get("project_id") !== main.project ||
      query.get("q") !== "Publish draft"
    ) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    captured();
    await hold;
    await route.fulfill({ response }).catch(() => {});
  });
  try {
    await page.getByLabel("Search task titles").fill("Publish draft");
    await read;
    await page.getByRole("button", { name: "Switch workspace" }).click();
    await page.getByLabel("Choose workspace").selectOption(other.workspace);
    await page.getByRole("link", { name: "Other workspace project" }).click();
  } finally {
    finish();
  }
  await expect(
    page.getByRole("link", { name: "Private handoff" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Publish draft" })).toHaveCount(
    0,
  );
  await page.goto(
    origin +
      `/tasks/${taskId}?workspace=${other.workspace}&project=${other.project}`,
  );
  await expect(page.getByRole("alert")).toContainText(
    "This task is unavailable",
  );
  await expect(
    page.getByRole("heading", { name: "Publish draft" }),
  ).toHaveCount(0);
});

test("sprint planning, close confirmation, frozen progress and history", async ({
  page,
}) => {
  await signIn(page);
  await page.goto(board(other));
  await page.getByRole("button", { name: "New sprint" }).click();
  await page.getByLabel("Sprint name").fill("Release sprint");
  await page.getByLabel("Start date").fill("2026-12-01");
  await page.getByLabel("End date").fill("2026-12-20");
  await page
    .getByRole("button", { name: "Create sprint", exact: true })
    .click();
  await page.getByRole("link", { name: "Release sprint", exact: true }).click();
  const selected = page.getByRole("region", { name: "Selected sprint" });
  await expect(selected.getByText("Planned", { exact: true })).toBeVisible();
  await selected.getByRole("button", { name: "Activate sprint" }).click();
  await expect(selected.getByText("Active", { exact: true })).toBeVisible();
  await page
    .getByRole("link", { name: "Unscheduled backlog", exact: true })
    .click();
  await page
    .getByRole("link", { name: "Private handoff", exact: true })
    .click();
  await page
    .getByLabel("Destination sprint")
    .selectOption({ label: "Release sprint · 2026-12-01" });
  await page.getByRole("button", { name: "Move to selected sprint" }).click();
  await expect(page.getByText("Task saved.", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Back to task board" }).click();
  await expect(
    selected.getByText("Current progress · 0 of 1 tasks done"),
  ).toBeVisible();
  await selected
    .getByRole("button", { name: "Close sprint: Release sprint" })
    .press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(
    "Unfinished work will move to the unscheduled Backlog column",
  );
  await dialog
    .getByRole("button", { name: "Confirm", exact: true })
    .press("Enter");
  await expect(
    selected.getByText("At closure · 0 of 1 tasks done"),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Private handoff", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("link", { name: "Unscheduled backlog", exact: true })
    .click();
  await page
    .getByRole("link", { name: "Private handoff", exact: true })
    .click();
  await expect(page.getByText("Todo → Backlog", { exact: true })).toBeVisible();
});

test("relative actions require a fully loaded unfiltered canonical column", async ({
  page,
}) => {
  await fixture.db.admin.query(
    `INSERT INTO codesync.tasks(id,project_id,created_by,title,title_key,position,status)
    SELECT gen_random_uuid(),$1,u.id,format('Paging card %s',i),format('paging card %s',i),i*1024,'todo'
    FROM codesync.users u CROSS JOIN generate_series(1,27) i WHERE u.email=$2`,
    [main.project, email],
  );
  await signIn(page);
  await page.goto(board(main) + "&status=todo");
  const column = page.getByRole("region", { name: "Todo", exact: true });
  await expect(
    column.getByRole("link", { name: "Paging card 1", exact: true }),
  ).toBeVisible();
  await column.getByText("Move Paging card 1", { exact: true }).press("Enter");
  await expect(
    column.getByRole("button", { name: "Move down", exact: true }),
  ).toHaveCount(0);
  await column.getByRole("button", { name: "Load more tasks" }).click();
  await expect(
    column.getByRole("button", { name: "Move down", exact: true }),
  ).toBeVisible();
  await column
    .getByRole("button", { name: "Move down", exact: true })
    .press("Enter");
  await expect(
    column.getByRole("link", { name: "Paging card 1", exact: true }),
  ).toBeFocused();
  await expect(column.getByRole("link").first()).toHaveText("Paging card 2");
  await page.getByLabel("Search task titles").fill("Paging card 1");
  await expect(page).toHaveURL(/q=Paging\+card\+1/);
  await column.getByText("Move Paging card 1", { exact: true }).press("Enter");
  await expect(
    column.getByRole("button", { name: "Move up", exact: true }),
  ).toHaveCount(0);
  const card = column.getByRole("listitem").filter({
    has: page.getByRole("link", { name: "Paging card 1", exact: true }),
  });
  await expect(card.getByLabel("Placement in the full column")).toBeVisible();
});
