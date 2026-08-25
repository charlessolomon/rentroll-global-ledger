import { closePool } from "../lib/db.js";
import { captureError, flushObservability, initObservability } from "../lib/observability.js";
import { drainNotifications, scheduleNotifications } from "./notifications.js";

/**
 * The cron entry point.
 *
 *   npm run job:notifications           # schedule, then drain
 *   npm run job:notifications schedule  # queue only, send nothing
 *   npm run job:notifications drain     # send what is queued
 *
 * Run it hourly. Both halves are safe to repeat: scheduling is idempotent
 * against the table's uniqueness constraint, and draining claims each row
 * before sending it.
 *
 * Deliberately a separate process from the API rather than a setInterval inside
 * it. Two API instances behind a load balancer would each run the timer, and
 * "why did that tenant get four reminders" is a bad way to discover you have
 * scaled horizontally. A cron runs once, wherever it is scheduled.
 */

const mode = process.argv[2] ?? "all";

async function main(): Promise<void> {
  initObservability();

  if (mode !== "drain") {
    const scheduled = await scheduleNotifications();
    console.log(
      `queued: ${scheduled.rentReminders} rent, ${scheduled.expiryReminders} expiry, ` +
        `${scheduled.complianceReminders} compliance, ${scheduled.applicationReminders} application`,
    );
  }

  if (mode !== "schedule") {
    const drained = await drainNotifications();
    console.log(
      `sent: ${drained.sent} of ${drained.attempted} attempted (${drained.failed} failed)`,
    );
  }
}

main()
  .catch(async (error) => {
    console.error("notification job failed", error);
    // A cron that fails silently is indistinguishable from one that had nothing
    // to do, and the queue grows either way. This is the run that most needs
    // reporting, so the flush below is not optional: a short-lived process
    // otherwise exits before the report leaves.
    captureError(error, { route: `cron:notifications:${mode}` });
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
    await flushObservability();
  });
