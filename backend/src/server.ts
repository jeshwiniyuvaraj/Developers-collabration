import { readConfig } from "./config/env.ts";
import { createPool } from "./database/pool.ts";
import { assertRuntimeDatabase, createApp } from "./app.ts";
import { audit } from "./middleware/request.ts";

async function start() {
  const config = readConfig();
  const pool = createPool(config);
  pool.on("error", () => audit("database_idle_connection_failed"));
  try {
    await assertRuntimeDatabase(pool);
    const application = await createApp(config, pool);
    let cleanup: Promise<unknown> | undefined;
    const timer = setInterval(() => {
      if (cleanup) return;
      cleanup = application
        .cleanup()
        .catch(() => audit("identity_cleanup_failed"))
        .finally(() => {
          cleanup = undefined;
        });
    }, config.CLEANUP_INTERVAL_SECONDS * 1000);
    timer.unref();
    const server = application.app.listen(config.PORT, config.HOST);
    server.on("listening", () =>
      audit("server_listening", { port: config.PORT }),
    );
    server.on("error", () => {
      audit("server_listener_failed", { port: config.PORT });
      process.exitCode = 1;
      shutdown();
    });
    server.requestTimeout = 15000;
    server.headersTimeout = 10000;
    let stopping = false;
    function shutdown() {
      if (stopping) return;
      stopping = true;
      clearInterval(timer);
      const force = setTimeout(() => server.closeAllConnections(), 15000);
      force.unref();
      server.close(() => {
        void Promise.all([cleanup, application.close()])
          .then(() => pool.end())
          .catch(() => {
            process.exitCode = 1;
            audit("shutdown_failed");
          })
          .finally(() => clearTimeout(force));
      });
    }
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
  } catch (error) {
    await pool.end();
    throw error;
  }
}

start().catch((error: unknown) => {
  process.exitCode = 1;
  const reason =
    error instanceof Error && error.message.startsWith("Invalid configuration:")
      ? error.message
      : "Check the database role, migrations and startup configuration.";
  audit("startup_failed", { reason });
});
