import { readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { readMigrationConfig } from "../config/env.ts";
import { createPool, transaction } from "./pool.ts";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

export async function migrate(pool: Pool) {
  const directory = new URL("../../../database/migrations/", import.meta.url);
  const files = (await readdir(directory))
    .filter((file) => /^\d{3}_[a-z_]+\.sql$/.test(file))
    .sort();
  await transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(90741301)");
    await client.query("CREATE SCHEMA IF NOT EXISTS codesync_migrations");
    await client.query("REVOKE ALL ON SCHEMA codesync_migrations FROM PUBLIC");
    await client.query(`CREATE TABLE IF NOT EXISTS codesync_migrations.applied (
      filename text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const { rows } = await client.query<{ filename: string; checksum: string }>(
      "SELECT filename, checksum FROM codesync_migrations.applied",
    );
    const applied = new Map(rows.map((row) => [row.filename, row.checksum]));
    if (rows.some((row) => !files.includes(row.filename)))
      throw new Error("Unknown applied migration.");
    for (const file of files) {
      const sql = (await readFile(new URL(file, directory), "utf8")).replaceAll(
        "\r\n",
        "\n",
      );
      const checksum = createHash("sha256").update(sql).digest("hex");
      if (applied.has(file)) {
        if (applied.get(file) !== checksum)
          throw new Error("Applied migration checksum differs.");
      } else {
        await client.query(sql);
        await client.query(
          "INSERT INTO codesync_migrations.applied(filename, checksum) VALUES ($1, $2)",
          [file, checksum],
        );
      }
    }
  });
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const pool = createPool(readMigrationConfig());
    try {
      await migrate(pool);
      console.log("Module 01 migrations verified.");
    } finally {
      await pool.end();
    }
  } catch {
    console.error(
      "Migration failed. Check migration role, database state, and configuration.",
    );
    process.exitCode = 1;
  }
}
