import { buildApp } from "./app.js";
import { env } from "./env.js";
import { closePool, verifyConnection } from "./lib/db.js";

/**
 * Process entrypoint and lifecycle.
 *
 * The shutdown path matters more than the startup one. A container host sends
 * SIGTERM and then kills the process a short time later; an API that exits
 * immediately drops in-flight requests, and one that never exits gets killed
 * mid-transaction. Both lose work. This waits for open requests to finish,
 * closes the pool, and gives up after a bounded grace period.
 */

async function main(): Promise<void> {
  // Fail before accepting traffic rather than surfacing the same failure as a
  // 500 on the first real request.
  await verifyConnection();

  const app = await buildApp();

  let shuttingDown = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;

    app.log.info({ signal }, "shutting down");

    const forceExit = setTimeout(() => {
      app.log.error("graceful shutdown timed out; forcing exit");
      process.exit(1);
    }, env.SHUTDOWN_GRACE_MS);
    // Do not let this timer alone keep the event loop alive.
    forceExit.unref();

    try {
      await app.close();
      await closePool();
      app.log.info("shutdown complete");
      process.exit(0);
    } catch (error) {
      app.log.error({ err: error }, "error during shutdown");
      process.exit(1);
    }
  };

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => void shutdown(signal));
  }

  // An unhandled rejection leaves the process in an unknown state. Log it and
  // exit so the host restarts a clean instance, rather than serving requests
  // from one whose invariants may no longer hold.
  process.on("unhandledRejection", (reason) => {
    app.log.fatal({ err: reason }, "unhandled rejection");
    void shutdown("unhandledRejection");
  });
  process.on("uncaughtException", (error) => {
    app.log.fatal({ err: error }, "uncaught exception");
    void shutdown("uncaughtException");
  });

  // 0.0.0.0 is required inside a container: binding to localhost makes the
  // service unreachable from outside it, which presents as a health-check
  // failure with no error in the logs.
  await app.listen({ port: env.PORT, host: "0.0.0.0" });
}

main().catch((error) => {
  console.error("failed to start:", error);
  process.exit(1);
});
