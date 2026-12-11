import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { demoId } from "../../backend/src/database/seed-data.ts";
import { seedDemo } from "../../backend/src/database/seed.ts";
import { browserFixture } from "./support.ts";

test("demo accounts open seeded pages and use real scoped APIs", async ({
  page,
}) => {
  const system = await browserFixture(4183);
  const password = randomBytes(24).toString("base64url");
  try {
    const seeds = await Promise.all([
      seedDemo(system.pool, password),
      seedDemo(system.pool, password),
    ]);
    expect(seeds.filter(Boolean)).toEqual([
      expect.objectContaining({ users: 8, tasks: 39, repositories: 2 }),
    ]);
    const workspace = demoId(100);
    const project = demoId(300);
    const scope = new URLSearchParams({
      workspace_id: workspace,
      project_id: project,
    });
    const frontendScope = new URLSearchParams({ workspace, project });
    await page.goto(system.origin + "/auth");
    await page
      .getByLabel("Email", { exact: true })
      .fill("alex@demo.codesync.test");
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Alex Morgan" }),
    ).toBeVisible();

    for (const [path, heading] of [
      [`/workspaces/${workspace}`, "Harbor Transit Lab"],
      [
        `/workspaces/${workspace}/teams/${demoId(200)}`,
        "Rail Data & Reliability",
      ],
      [`/workspaces/${workspace}/members`, "Workspace members"],
      [`/workspaces/${workspace}/invitations`, "Pending invitations"],
      [`/workspaces/${workspace}/settings`, "Workspace settings"],
      [`/projects/${project}`, "Rail Arrival API"],
      [`/tasks?${frontendScope}`, "Tasks and sprints"],
      [
        `/tasks/${demoId(1002)}?${frontendScope}`,
        "Record snapshot for overnight replay",
      ],
      [`/repositories?${scope}`, "Repositories"],
    ]) {
      await page.goto(system.origin + path);
      await expect(
        page.getByRole("heading", { name: heading, exact: true }),
      ).toBeVisible();
    }
    await page.goto(system.origin + `/repositories/${demoId(702)}`);
    await expect(
      page.getByText("Access revoked", { exact: true }),
    ).toBeVisible();

    const api = (path: string) => `${system.origin}/api/v1${path}`;
    const request = page.request;
    const first = await request.get(api(`/tasks?${scope}&limit=2`));
    expect(first.ok()).toBe(true);
    const firstPage = (await first.json()).data;
    expect(firstPage.items).toHaveLength(2);
    expect(firstPage.next_cursor).toBeTruthy();
    const next = await request.get(
      api(
        `/tasks?${scope}&limit=2&cursor=${encodeURIComponent(firstPage.next_cursor)}`,
      ),
    );
    const nextPage = (await next.json()).data;
    expect(nextPage.items).toHaveLength(2);
    expect(
      nextPage.items.some((item: { id: string }) =>
        firstPage.items.some((prior: { id: string }) => prior.id === item.id),
      ),
    ).toBe(false);
    const filtered = await request.get(api(`/tasks?${scope}&q=caf%C3%A9`));
    expect((await filtered.json()).data.items).toHaveLength(1);
    expect((await request.get(api(`/projects/${demoId(304)}`))).status()).toBe(
      404,
    );
    expect(
      (await request.get(api(`/repositories/${demoId(701)}/commits`))).status(),
    ).toBe(409);

    const session = await request.get(api("/auth/me"));
    const headers = {
      Origin: system.origin,
      "X-CSRF-Token": session.headers()["x-csrf-token"]!,
    };
    const created = await request.post(api("/tasks"), {
      headers,
      data: {
        workspace_id: workspace,
        project_id: project,
        title: "Verify pilot rollback checklist",
      },
    });
    expect(created.status()).toBe(201);
    const task = (await created.json()).data;
    const updated = await request.patch(api(`/tasks/${task.id}`), {
      headers,
      data: {
        version: task.version,
        title: "Verify overnight rollback checklist",
      },
    });
    expect(updated.status()).toBe(200);
    const version = (await updated.json()).data.version;
    expect(
      (
        await request.delete(api(`/tasks/${task.id}?version=${version}`), {
          headers,
        })
      ).status(),
    ).toBe(204);
    expect((await request.get(api(`/tasks/${task.id}`))).status()).toBe(404);
  } finally {
    await system.close();
  }
});
