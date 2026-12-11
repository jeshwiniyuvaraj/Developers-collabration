import { readConfig } from "./config/env.ts";
import { createPool } from "./database/pool.ts";
import { assertRuntimeDatabase, createApp } from "./app.ts";
import { audit } from "./middleware/request.ts";

const errorCode = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error
    ? error.code
    : undefined;

function listenerReason(error: unknown) {
  switch (errorCode(error)) {
    case "EADDRINUSE":
      return "The API port is already in use. Check the running API before starting another instance.";
    case "EADDRNOTAVAIL":
      return "The configured API host is unavailable on this machine.";
    case "EACCES":
      return "The process lacks permission to bind the configured API address.";
    default:
      return "The API could not bind the configured host and port.";
  }
}

function startupReason(error: unknown) {
  if (
    error instanceof Error &&
    error.message.startsWith("Invalid configuration:")
  )
    return error.message;
  switch (errorCode(error)) {
    case "ECONNREFUSED":
      return "PostgreSQL refused the connection. Check the configured host and port and start the database.";
    case "28P01":
    case "28000":
      return "PostgreSQL rejected the runtime login. Check the configured database role and credentials.";
    case "3D000":
      return "The configured PostgreSQL database does not exist.";
    default:
      return "Check PostgreSQL connectivity, runtime grants, and applied migrations.";
  }
}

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
      cleanup = Promise.all([
        application.cleanup().catch(() => audit("identity_cleanup_failed")),
        application
          .cleanupWorkspaces()
          .catch(() => audit("workspace_cleanup_failed")),
        application.cleanupGitHub().catch(() => audit("github_cleanup_failed")),
      ]).finally(() => {
        cleanup = undefined;
      });
    }, config.CLEANUP_INTERVAL_SECONDS * 1000);
    timer.unref();
    const server = application.app.listen(config.PORT, config.HOST);
    application.attachChat(server);
    server.on("listening", () => {
      application.startGitHubWorker();
      audit("server_listening", { port: config.PORT });
    });
    server.on("error", (error) => {
      audit("server_listener_failed", {
        port: config.PORT,
        reason: listenerReason(error),
      });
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
      application.stopChat();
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
  audit("startup_failed", { reason: startupReason(error) });
});
