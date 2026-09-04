/**
 * Creates a real organisation and its first administrator.
 *
 *   node --env-file=.env scripts/provision-org.mjs \
 *     --name "Roston Investment" \
 *     --admin-email charles@rostoninvestment.com \
 *     --admin-name "Charles Solomon" \
 *     --country NG --currency NGN --jurisdictions NG-LA,US-TX
 *
 * WHY THIS EXISTS. Until now the only way into Rentroll was supabase/seed.sql.
 * There is no organisation-creation endpoint and no invitation flow, so a real
 * customer could not be onboarded at all: the product had users only because a
 * fixture file inserted them. This is the bootstrap half of that gap — the one
 * that cannot be an in-app action, because the first administrator of the first
 * organisation has nobody to invite them.
 *
 * Everyone after them is invited from Administration -> Members, which goes
 * through POST /v1/organisations/:id/members and requires user.invite.
 *
 * THE AUTH USER IS CREATED THROUGH THE ADMIN API, NOT BY INSERTING INTO
 * auth.users. Hand-inserting works only if you also fill confirmation_token,
 * recovery_token, email_change and email_change_token_new with empty strings —
 * GoTrue scans them into non-nullable Go strings, and a NULL makes every later
 * sign-in fail with a 500 that names none of those columns (see the comment in
 * supabase/seed.sql). The admin API cannot get that wrong, which is why the
 * production path uses it and the fixture file does not.
 *
 * Idempotent. Re-running adopts the existing organisation and account rather
 * than duplicating or failing, so it is safe to re-run after a partial failure.
 */
import pg from "pg";
import { createClient } from "@supabase/supabase-js";

// --------------------------------------------------------------- arguments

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

const USAGE = `
usage: node --env-file=.env scripts/provision-org.mjs [options]

  --name           <text>    Organisation display name              (required)
  --admin-email    <email>   First administrator's email            (required)
  --admin-name     <text>    First administrator's full name        (required)

  --legal-name     <text>    Registered legal name       (default: --name)
  --slug           <text>    URL slug                    (default: from --name)
  --country        NG|US     Home country               (default: NG)
  --currency       NGN|USD   Reporting currency         (default: NGN for NG, USD for US)
  --jurisdictions  <list>    Comma separated            (default: NG-LA for NG, US-TX for US)
  --brand-color    <hex>     Brand colour               (default: #1F5C4A)
  --support-email  <email>   Shown to tenants           (default: --admin-email)
  --support-phone  <text>
  --password       <text>    Set a password instead of emailing an invitation
  --dry-run                  Report what would happen and write nothing
`.trim();

function fail(message) {
  console.error(`\n${message}\n\n${USAGE}\n`);
  process.exit(2);
}

const name = typeof args.name === "string" ? args.name.trim() : "";
const adminEmail =
  typeof args["admin-email"] === "string" ? args["admin-email"].trim().toLowerCase() : "";
const adminName = typeof args["admin-name"] === "string" ? args["admin-name"].trim() : "";

if (!name) fail("--name is required.");
if (!adminEmail) fail("--admin-email is required.");
if (!adminName) fail("--admin-name is required.");
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(adminEmail))
  fail(`--admin-email is not an email: ${adminEmail}`);

const country = (typeof args.country === "string" ? args.country : "NG").toUpperCase();
if (country !== "NG" && country !== "US") fail(`--country must be NG or US, got ${country}`);

const currency = (
  typeof args.currency === "string" ? args.currency : country === "NG" ? "NGN" : "USD"
).toUpperCase();
if (currency !== "NGN" && currency !== "USD")
  fail(`--currency must be NGN or USD, got ${currency}`);

const slug =
  typeof args.slug === "string" && args.slug.trim()
    ? args.slug.trim().toLowerCase()
    : name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40);

if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) fail(`--slug is not usable: ${slug}`);

const jurisdictions = (
  typeof args.jurisdictions === "string" && args.jurisdictions.trim()
    ? args.jurisdictions
    : country === "NG"
      ? "NG-LA"
      : "US-TX"
)
  .split(",")
  .map((entry) => entry.trim().toUpperCase())
  .filter(Boolean);

const legalName = typeof args["legal-name"] === "string" ? args["legal-name"].trim() : name;
const brandColor = typeof args["brand-color"] === "string" ? args["brand-color"].trim() : "#1F5C4A";
const supportEmail =
  typeof args["support-email"] === "string" ? args["support-email"].trim() : adminEmail;
const supportPhone =
  typeof args["support-phone"] === "string" ? args["support-phone"].trim() : null;
const password = typeof args.password === "string" ? args.password : null;
const dryRun = args["dry-run"] === true;

/**
 * The demo fixture owns these ids and slugs. Provisioning must never adopt or
 * overwrite one: `npm run seed` rewrites everything hanging off them on every
 * run, so a real organisation that landed on a demo id would be silently
 * emptied by the next reseed.
 */
const DEMO_SLUGS = new Set(["ashgrove", "katampe"]);
const DEMO_EMAIL_DOMAINS = new Set(["ashgroveestates.ng", "ashgroveestates.com", "example.com"]);

if (DEMO_SLUGS.has(slug)) {
  fail(`"${slug}" is a demo organisation owned by supabase/seed.sql. Choose another --slug.`);
}
if (DEMO_EMAIL_DOMAINS.has(adminEmail.split("@")[1])) {
  fail(`${adminEmail} is a demo account domain. Use a real address for a real organisation.`);
}

// --------------------------------------------------------------- environment

const databaseUrl = process.env.DATABASE_URL;
const supabaseUrl = process.env.SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!databaseUrl) fail("DATABASE_URL is not set. Run with --env-file=.env from server/.");
if (!supabaseUrl) fail("SUPABASE_URL is not set.");
if (!serviceRoleKey) fail("SUPABASE_SERVICE_ROLE_KEY is not set.");

console.log(`
Organisation   ${name}   (${slug})
Legal name     ${legalName}
Country        ${country}, reporting in ${currency}
Jurisdictions  ${jurisdictions.join(", ")}
Administrator  ${adminName} <${adminEmail}>
Access         ${password ? "password set on the command line" : "invitation email"}
Target         ${supabaseUrl}
${dryRun ? "\nDRY RUN — nothing will be written.\n" : ""}`);

if (dryRun) process.exit(0);

// Same reasoning as seed.mjs: pg 8.14+ reads sslmode=require in the URL as
// verify-full, which would override the explicit ssl option below.
const client = new pg.Client({
  connectionString: databaseUrl.replace(/[?&]sslmode=[^&]*/g, ""),
  ssl: { rejectUnauthorized: false },
  statement_timeout: 60_000,
});

const auth = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

/** Finds an existing auth account by email, paging until it is found or exhausted. */
async function findAuthUser(email) {
  for (let page = 1; page <= 20; page += 1) {
    const { data, error } = await auth.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`listing accounts failed: ${error.message}`);
    const hit = data.users.find((user) => user.email?.toLowerCase() === email);
    if (hit) return hit;
    if (data.users.length < 200) return null;
  }
  return null;
}

let exitCode = 0;

try {
  await client.connect();

  // ------------------------------------------------------------- preflight
  //
  // Both of these are checked BEFORE anything is written. Creating the auth
  // account first and then discovering the jurisdiction does not exist would
  // leave an orphaned login behind.

  const { rows: knownJurisdictions } = await client.query(
    "select code from public.jurisdictions where code = any($1::text[])",
    [jurisdictions],
  );
  const missing = jurisdictions.filter(
    (code) => !knownJurisdictions.some((row) => row.code === code),
  );
  if (missing.length) {
    const { rows: all } = await client.query("select code from public.jurisdictions order by code");
    throw new Error(
      `unknown jurisdiction(s): ${missing.join(", ")}. ` +
        `Available: ${all.map((row) => row.code).join(", ")}`,
    );
  }

  const { rows: adminRole } = await client.query(
    "select id from public.roles where key = 'admin' and organisation_id is null",
  );
  if (!adminRole.length) {
    throw new Error(
      "the platform 'admin' role preset is missing — migration 0007 has not been applied.",
    );
  }
  const adminRoleId = adminRole[0].id;

  // ------------------------------------------------------------- auth account

  let authUser = await findAuthUser(adminEmail);

  if (authUser) {
    console.log(`account       exists already (${authUser.id}) — adopting it`);
  } else if (password) {
    const { data, error } = await auth.auth.admin.createUser({
      email: adminEmail,
      password,
      email_confirm: true,
      user_metadata: { name: adminName },
    });
    if (error) throw new Error(`creating the account failed: ${error.message}`);
    authUser = data.user;
    console.log(`account       created with the supplied password (${authUser.id})`);
  } else {
    const { data, error } = await auth.auth.admin.inviteUserByEmail(adminEmail, {
      data: { name: adminName },
    });
    if (error) {
      throw new Error(
        `sending the invitation failed: ${error.message}. ` +
          `Supabase sends invitations through the project's SMTP settings; with none ` +
          `configured, re-run with --password to set one directly instead.`,
      );
    }
    authUser = data.user;
    console.log(`account       invited by email (${authUser.id})`);
  }

  // ------------------------------------------------------------- the rows
  //
  // One transaction. A half-provisioned organisation — rows but no membership,
  // or a membership pointing at no organisation — is worse than none, because
  // the administrator can sign in and sees an account that belongs nowhere.

  await client.query("begin");

  await client.query(
    `insert into public.users (id, name, email, user_class)
     values ($1, $2, $3, 'INTERNAL')
     on conflict (id) do update set
       name = excluded.name, email = excluded.email, user_class = 'INTERNAL'`,
    [authUser.id, adminName, adminEmail],
  );

  const { rows: orgRows } = await client.query(
    `insert into public.organisations
       (slug, name, legal_name, brand_color, country, reporting_currency, support_email, support_phone)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     on conflict (slug) do update set
       name               = excluded.name,
       legal_name         = excluded.legal_name,
       brand_color        = excluded.brand_color,
       country            = excluded.country,
       reporting_currency = excluded.reporting_currency,
       support_email      = excluded.support_email,
       support_phone      = excluded.support_phone,
       archived_at        = null
     returning id, (xmax = 0) as inserted`,
    [slug, name, legalName, brandColor, country, currency, supportEmail, supportPhone],
  );
  const organisationId = orgRows[0].id;
  console.log(
    `organisation  ${orgRows[0].inserted ? "created" : "already existed, updated"} (${organisationId})`,
  );

  for (const code of jurisdictions) {
    await client.query(
      `insert into public.organisation_jurisdictions (organisation_id, jurisdiction_code)
       values ($1, $2) on conflict do nothing`,
      [organisationId, code],
    );
  }

  await client.query(
    "insert into public.ai_settings (organisation_id) values ($1) on conflict do nothing",
    [organisationId],
  );

  // scope_all = true: the first administrator must be able to see everything
  // they are about to create, and there are no properties yet to scope them to.
  const { rows: membershipRows } = await client.query(
    `insert into public.memberships (organisation_id, user_id, role_id, title, scope_all)
     values ($1, $2, $3, $4, true)
     on conflict (organisation_id, user_id) do update set
       role_id = excluded.role_id, title = excluded.title, scope_all = true, active = true
     returning id`,
    [organisationId, authUser.id, adminRoleId, "Administrator"],
  );

  await client.query("commit");

  console.log(`membership    admin, unscoped (${membershipRows[0].id})`);
  console.log(`
Done. ${adminName} can sign in at the app's sign-in screen as ${adminEmail}${
    password ? "" : " once the invitation email is accepted"
  }.

The organisation starts genuinely empty — no properties, units, tenancies or
charges. Add the first property from Properties -> New property, then invite
colleagues from Administration -> Members.
`);
} catch (error) {
  await client.query("rollback").catch(() => {});
  console.error(`\nprovisioning failed: ${error.message}`);
  if (error.detail) console.error(`DETAIL: ${error.detail}`);
  if (error.hint) console.error(`HINT: ${error.hint}`);
  exitCode = 1;
} finally {
  await client.end().catch(() => {});
  process.exit(exitCode);
}
