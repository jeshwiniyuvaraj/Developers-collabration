import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import type { ViteDevServer } from "vite";
import type { Server } from "node:http";
import { fixture } from "../../backend/test/integration/support.ts";

export async function seedVerifiedAccount(
  db: Awaited<ReturnType<typeof fixture>>["db"],
  name: string,
  email: string,
  hash: string,
) {
  const id = randomUUID();
  await db.admin.query(
    "INSERT INTO codesync.users (id, email, password_hash, verified_at) VALUES ($1, $2, $3, now())",
    [id, email, hash],
  );
  await db.admin.query(
    "INSERT INTO codesync.profiles (user_id, display_name) VALUES ($1, $2)",
    [id, name],
  );
}

export async function browserFixture(
  port: number,
  env: NodeJS.ProcessEnv = {},
) {
  const origin = `http://127.0.0.1:${port}`;
  const system = await fixture(origin, env);
  let backend: Server | undefined;
  let frontend: ViteDevServer | undefined;
  async function close() {
    try {
      await frontend?.close();
      const server = backend;
      if (server?.listening)
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
    } finally {
      await system.close();
    }
  }
  try {
    backend = system.app.listen(0, "127.0.0.1");
    system.attachChat(backend);
    await once(backend, "listening");
    const address = backend.address();
    if (!address || typeof address === "string")
      throw new Error("No API socket.");
    frontend = await createServer({
      root: fileURLToPath(new URL("../../frontend/", import.meta.url)),
      configFile: false,
      server: {
        host: "127.0.0.1",
        port,
        strictPort: true,
        proxy: {
          "/api": `http://127.0.0.1:${address.port}`,
          "/socket.io": {
            target: `http://127.0.0.1:${address.port}`,
            ws: true,
          },
        },
      },
    });
    await frontend.listen();
    return { ...system, close };
  } catch (error) {
    await close();
    throw error;
  }
}
