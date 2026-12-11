import { randomBytes } from "node:crypto";
import { expect, test } from "vitest";
import { demoId } from "../../src/database/seed-data.ts";
import { seedDemo } from "../../src/database/seed.ts";
import { fixture } from "./support.ts";

test("a fixture ID conflict rolls back all seed inserts and preserves existing data", async () => {
  const system = await fixture();
  try {
    await system.pool.query(
      "INSERT INTO codesync.skills (id,name) VALUES ($1,'Existing operator skill')",
      [demoId(50)],
    );
    await expect(
      seedDemo(system.pool, randomBytes(24).toString("base64url")),
    ).rejects.toMatchObject({ code: "23505" });
    expect(
      (await system.pool.query("SELECT id FROM codesync.users")).rows,
    ).toEqual([]);
    expect(
      (await system.pool.query("SELECT id FROM codesync.workspaces")).rows,
    ).toEqual([]);
    expect(
      (await system.pool.query("SELECT id,name FROM codesync.skills")).rows,
    ).toEqual([{ id: demoId(50), name: "Existing operator skill" }]);
  } finally {
    await system.close();
  }
});
