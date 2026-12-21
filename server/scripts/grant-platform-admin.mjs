/**
 * Grants or revokes platform ownership.
 *
 *   node --env-file=.env scripts/grant-platform-admin.mjs --email you@example.com
 *   node --env-file=.env scripts/grant-platform-admin.mjs --email you@example.com --revoke
 *   node --env-file=.env scripts/grant-platform-admin.mjs --list
 *
 * THIS IS THE ONLY WAY TO BECOME A PLATFORM OWNER. There is no endpoint and no
 * screen, by design: the capability crosses the organisation boundary, so it
 * must require direct database credentials rather than a web session that
 * could be stolen or escalated into.
 *
 * `authenticated` has no UPDATE privilege on users.platform_admin (migration
 * 0041 revokes it), so even a compromised admin session cannot set it through
 * PostgREST either.
 */
import pg from "pg";

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      out[key] = true;
    } else {
      out[key] = next;
      i += 1;
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));

if (!args.list && typeof args.email !== "string") {
  console.error(
    "usage: grant-platform-admin.mjs --email <address> [--revoke]\n" +
      "       grant-platform-admin.mjs --list",
  );
  process.exit(2);
}

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/g, ""),
  ssl: { rejectUnauthorized: false },
});

await client.connect();

try {
  if (args.list) {
    const { rows } = await client.query(
      "select email, name from public.users where platform_admin order by email",
    );
    if (rows.length === 0) {
      console.log("No platform owners.");
    } else {
      console.log(`${rows.length} platform owner(s):`);
      for (const row of rows) console.log(`  ${row.email}  ${row.name}`);
    }
    process.exit(0);
  }

  const grant = args.revoke !== true;

  const { rows } = await client.query(
    `update public.users set platform_admin = $2 where email = $1
     returning id, email, name, platform_admin`,
    [String(args.email).trim().toLowerCase(), grant],
  );

  const user = rows[0];
  if (!user) {
    console.error(
      `No user with the email ${args.email}. They must have signed in at least once, or been ` +
        `provisioned with scripts/provision-org.mjs, before they can be made a platform owner.`,
    );
    process.exit(1);
  }

  await client.query(
    `insert into public.platform_audit (actor_user_id, action, detail)
     values ($1, $2, $3::jsonb)`,
    [
      user.id,
      grant ? "platform_admin.granted" : "platform_admin.revoked",
      JSON.stringify({ email: user.email, by: "scripts/grant-platform-admin.mjs" }),
    ],
  );

  console.log(
    `${grant ? "Granted" : "Revoked"} platform ownership for ${user.name} <${user.email}>.`,
  );
  console.log(
    grant
      ? "They see the Platform area after their next sign-in. It can create and list " +
          "organisations and nothing else: no property, tenancy, person, payment or message " +
          "in any organisation is readable through it."
      : "They lose the Platform area on their next request.",
  );
} finally {
  await client.end();
}
