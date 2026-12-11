import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import type { Pool } from "pg";
import { assertRuntimeDatabase } from "../app.ts";
import { readConfig } from "../config/env.ts";
import { PasswordWork } from "../modules/auth/auth.crypto.ts";
import { createPool, transaction } from "./pool.ts";
import { demoAccountCount, demoId, insertDemoData } from "./seed-data.ts";

export async function seedDemo(pool: Pool, password: string) {
  const passwordLength = [...password].length;
  if (passwordLength < 12 || passwordLength > 128 || password.trim() === "")
    throw new Error(
      "Set DEMO_SEED_PASSWORD to a development password of 12–128 characters.",
    );
  const passwordWork = new PasswordWork(1);
  // Each account receives a separate Argon2id salt.
  const hashes: string[] = [];
  for (let account = 0; account < demoAccountCount; account++)
    hashes.push(await passwordWork.hash(password));
  return transaction(pool, async (client) => {
    await client.query("SET LOCAL lock_timeout = '2s'");
    await client.query("SELECT pg_advisory_xact_lock(880031605)");
    // A durable fixture workspace is the marker for the entire committed dataset.
    const existing = await client.query(
      "SELECT id FROM codesync.workspaces WHERE id = $1",
      [demoId(100)],
    );
    if (existing.rowCount) return null;
    return insertDemoData(client, hashes);
  });
}

async function main() {
  const config = readConfig();
  const password = process.env.DEMO_SEED_PASSWORD ?? "";
  const confirmation = process.argv[2];
  const database = new URL(config.DATABASE_URL);
  const databaseName = decodeURIComponent(database.pathname.slice(1));
  if (
    !["development", "test"].includes(process.env.NODE_ENV ?? "") ||
    !["127.0.0.1", "[::1]", "localhost"].includes(database.hostname) ||
    !["127.0.0.1", "[::1]", "localhost"].includes(
      new URL(config.PUBLIC_ORIGIN).hostname,
    ) ||
    process.argv.length !== 3 ||
    confirmation !== databaseName
  ) {
    console.error(
      "Seeding requires explicit development/test mode, a loopback app and database, and confirmation of the DATABASE_URL database name.",
    );
    process.exitCode = 1;
    return;
  }
  if (
    [...password].length < 12 ||
    [...password].length > 128 ||
    !password.trim()
  ) {
    console.error(
      "Set DEMO_SEED_PASSWORD to a development password of 12–128 characters.",
    );
    process.exitCode = 1;
    return;
  }
  const pool = createPool(config);
  try {
    await assertRuntimeDatabase(pool);
    const inserted = await seedDemo(pool, password);
    if (inserted) console.table(inserted);
    else
      console.log(
        "Demo workspace already exists. No rows were inserted or changed.",
      );
  } finally {
    await pool.end();
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    await main();
  } catch (error) {
    const state =
      error &&
      typeof error === "object" &&
      "code" in error &&
      typeof error.code === "string" &&
      /^[0-9A-Z]{5}$/.test(error.code)
        ? ` (${error.code})`
        : "";
    console.error(
      `Seed failed${state}. Check local configuration, applied migrations, and demo fixture name or ID collisions.`,
    );
    process.exitCode = 1;
  }
}
