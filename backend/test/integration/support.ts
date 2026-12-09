import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { setTimeout as pause } from "node:timers/promises";
import pg from "pg";
import { SMTPServer } from "smtp-server";
import { createApp } from "../../src/app.ts";
import { readConfig } from "../../src/config/env.ts";
import { migrate } from "../../src/database/migrate.ts";
import { createPool } from "../../src/database/pool.ts";
import { opaqueSecret } from "../../src/modules/auth/auth.crypto.ts";

export async function testDatabase() {
  const provided = process.env.TEST_DATABASE_URL;
  if (!provided)
    throw new Error(
      "Set TEST_DATABASE_URL to an administrator URL for an isolated test cluster.",
    );
  const url = new URL(provided);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    throw new Error(
      "The disposable-cluster harness requires loopback PostgreSQL.",
    );
  const admin = new pg.Pool({
    connectionString: url.href,
    connectionTimeoutMillis: 3000,
  });
  const suffix = randomBytes(6).toString("hex");
  const database = `codesync_test_${suffix}`;
  const owner = `owner_${suffix}`;
  const runtime = `runtime_${suffix}`;
  const ownerPassword = opaqueSecret();
  const runtimePassword = opaqueSecret();
  function connection(user: string, password: string) {
    const values = new URL(url);
    values.username = user;
    values.password = password;
    values.pathname = `/${database}`;
    return values.href;
  }
  try {
    await admin.query(`DO $$ BEGIN CREATE ROLE codesync_app NOLOGIN;
      EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$`);
    // All identifiers and password literals below are locally generated ASCII.
    await admin.query(
      `CREATE ROLE "${owner}" LOGIN PASSWORD '${ownerPassword}'`,
    );
    await admin.query(
      `CREATE ROLE "${runtime}" LOGIN PASSWORD '${runtimePassword}'`,
    );
    await admin.query(`GRANT codesync_app TO "${runtime}"`);
    await admin.query(`CREATE DATABASE "${database}" OWNER "${owner}"`);
    await admin.query(`REVOKE CONNECT ON DATABASE "${database}" FROM PUBLIC`);
    await admin.query(
      `GRANT CONNECT ON DATABASE "${database}" TO "${runtime}"`,
    );
    const ownerPool = new pg.Pool({
      connectionString: connection(owner, ownerPassword),
      connectionTimeoutMillis: 3000,
    });
    const isolatedAdmin = new pg.Pool({
      connectionString: new URL(`/${database}`, url).href,
      connectionTimeoutMillis: 3000,
    });
    return {
      url: connection(runtime, runtimePassword),
      ownerPool,
      admin: isolatedAdmin,
      async close() {
        await Promise.all([isolatedAdmin.end(), ownerPool.end()]);
        try {
          await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);
          await admin.query(`DROP ROLE "${runtime}", "${owner}"`);
        } finally {
          await admin.end();
        }
      },
    };
  } catch (error) {
    try {
      await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await admin.query(`DROP ROLE IF EXISTS "${runtime}", "${owner}"`);
    } finally {
      await admin.end();
    }
    throw error;
  }
}

export async function smtpSink() {
  const messages: { recipient: string; raw: string }[] = [];
  let rejected = false;
  let latency = 0;
  const smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["AUTH", "STARTTLS"],
    disableReverseLookup: true,
    onData(stream, session, callback) {
      let raw = "";
      stream.setEncoding("utf8");
      stream.on("data", (part: string) => {
        raw += part;
      });
      stream.on("error", callback);
      stream.on("end", () => {
        if (rejected) {
          callback(new Error("Synthetic SMTP denial"));
          return;
        }
        setTimeout(() => {
          messages.push({
            recipient: session.envelope.rcptTo[0]?.address ?? "",
            raw,
          });
          callback(null);
        }, latency);
      });
    },
  });
  smtp.listen(0, "127.0.0.1");
  await once(smtp.server, "listening");
  const address = smtp.server.address();
  if (!address || typeof address === "string")
    throw new Error("No SMTP socket.");
  return {
    port: address.port,
    messages,
    reject(value: boolean) {
      rejected = value;
    },
    latency(ms: number) {
      latency = ms;
    },
    async link(recipient: string, index = 0) {
      for (let attempt = 0; attempt < 160; attempt++) {
        const entry = messages.filter(
          (message) => message.recipient === recipient,
        )[index];
        if (entry) {
          const match = entry.raw
            .replace(/=\r?\n/g, "")
            .replaceAll("=3D", "=")
            .match(/https?:\/\/[^\s]+#token=[A-Za-z0-9_-]+/);
          if (!match?.[0]) throw new Error("No link in synthetic mail.");
          return new URL(match[0]);
        }
        await pause(25);
      }
      throw new Error("Synthetic mail did not arrive.");
    },
    close: () => new Promise<void>((resolve) => smtp.close(resolve)),
  };
}

export async function fixture(
  origin = "http://127.0.0.1:4175",
  env: NodeJS.ProcessEnv = {},
) {
  const db = await testDatabase();
  const sink = await smtpSink();
  try {
    await migrate(db.ownerPool);
    const config = readConfig({
      NODE_ENV: "test",
      DATABASE_URL: db.url,
      PUBLIC_ORIGIN: origin,
      SESSION_SECRET: opaqueSecret(),
      SMTP_MODE: "local",
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: String(sink.port),
      SMTP_FROM: "accounts@codesync.test",
      RATE_NETWORK_READS: "1000",
      RATE_NETWORK_WRITES: "1000",
      RATE_NETWORK_CREDENTIALS: "1000",
      RATE_NETWORK_MAIL: "1000",
      RATE_NETWORK_TOKEN: "1000",
      RATE_SCOPED_CREDENTIALS: "100",
      RATE_SCOPED_TOKEN: "100",
      RATE_SCOPED_READS: "1000",
      RATE_SCOPED_WRITES: "100",
      MAIL_ISSUE_COOLDOWN_SECONDS: "1",
      MAIL_PUBLIC_MIN_MS: "25",
      AVATAR_ORIGINS: "https://images.example.test",
      ...env,
    });
    const pool = createPool(config);
    const logs: {
      event: string;
      fields: Record<string, string | number> | undefined;
    }[] = [];
    const app = await createApp(config, pool, (event, fields) =>
      logs.push({ event, fields }),
    );
    return {
      ...app,
      db,
      sink,
      origin,
      pool,
      logs,
      config,
      async close() {
        try {
          await app.close();
        } finally {
          await Promise.all([sink.close(), pool.end()]);
          await db.close();
        }
      },
    };
  } catch (error) {
    await Promise.all([sink.close(), db.close()]);
    throw error;
  }
}
