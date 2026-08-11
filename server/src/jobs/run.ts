import { closePool } from "../lib/db.js";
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
  .catch((error) => {
    console.error("notification job failed", error);
    process.exitCode = 1;
  })
  .finally(() => closePool());
