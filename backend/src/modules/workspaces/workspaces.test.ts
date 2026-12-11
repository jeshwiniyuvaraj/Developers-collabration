import { randomUUID } from "node:crypto";
import { describe, expect, test } from "vitest";
import { opaqueSecret } from "../auth/auth.crypto.ts";
import { WorkspaceCursors } from "./workspaces.cursor.ts";
import { canInvite } from "./workspaces.policy.ts";
import {
  detailQuery,
  inviteCreate,
  memberUpdate,
  nameKey,
  workspaceCreate,
} from "./workspaces.schema.ts";

describe("workspace contract", () => {
  test("normalizes slugs and team names and rejects unauthorized input fields", () => {
    expect(
      workspaceCreate.parse({ name: " Build ", slug: " TEAM-One " }),
    ).toEqual({ name: "Build", slug: "team-one" });
    expect(
      workspaceCreate.safeParse({ name: "Build", slug: "team--one" }).success,
    ).toBe(false);
    expect(nameKey("Cafe\u0301")).toBe(nameKey("CAFÉ"));
    expect(
      inviteCreate.safeParse({ email: "sample@example.test", role: "owner" })
        .success,
    ).toBe(false);
    expect(
      memberUpdate.safeParse({ action: "transfer_ownership", role: "owner" })
        .success,
    ).toBe(false);
    expect(detailQuery.safeParse({ activity_limit: "10" }).success).toBe(false);
  });

  test("assigns grant ceilings to every role", () => {
    expect(canInvite("owner", "admin")).toBe(true);
    expect(canInvite("owner", "member")).toBe(true);
    expect(canInvite("admin", "member")).toBe(true);
    expect(canInvite("admin", "admin")).toBe(false);
    expect(canInvite("member", "member")).toBe(false);
  });

  test("signs pagination positions and rejects reuse in another scope", async () => {
    const cursors = new WorkspaceCursors(opaqueSecret());
    const first = {
      item: "Alpha",
      position: { key: "alpha", id: randomUUID() },
    };
    const second = {
      item: "Beta",
      position: { key: "beta", id: randomUUID() },
    };
    const page = await cursors.page(
      ["teams", "actor", "workspace"],
      { limit: 1 },
      async (after, count) => {
        expect(after).toBeNull();
        expect(count).toBe(2);
        return [first, second];
      },
    );
    expect(page.items).toEqual(["Alpha"]);
    const cursor = page.next_cursor ?? "";
    const next = await cursors.page(
      ["teams", "actor", "workspace"],
      { cursor },
      async (after) => {
        expect(after).toEqual(first.position);
        return [second];
      },
    );
    expect(next).toEqual({ items: ["Beta"], next_cursor: null });
    await expect(
      cursors.page(
        ["teams", "different actor", "workspace"],
        { cursor },
        async () => [],
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});
