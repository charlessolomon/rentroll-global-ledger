/**
 * End-to-end smoke test against a RUNNING API and the real Supabase project.
 *
 *   npm run smoke                      # against http://localhost:3001
 *   API_URL=https://… npm run smoke    # against a deployment
 *
 * This is deliberately not a unit test. It signs in through GoTrue with the
 * demo passwords, takes the returned access token, and calls the HTTP API the
 * browser calls — so it exercises JWKS verification, the auth plugin, RLS, the
 * permission layer and the response schemas in one pass. `rls.test.ts` proves
 * the policies; this proves the wiring on top of them.
 *
 * The assertions that matter are the ACCESS ones. Adaeze (admin) and Segun
 * (scoped agent) hit identical URLs and must get different row counts — that
 * difference is the product's entire security story, and it is the thing most
 * likely to break silently when an endpoint is added.
 */

const API = (process.env.API_URL ?? "http://localhost:3001").replace(/\/$/, "");
const SUPABASE_URL = (process.env.SUPABASE_URL ?? "").replace(/\/$/, "");
const ANON = process.env.SUPABASE_ANON_KEY ?? "";
const PASSWORD = process.env.DEMO_PASSWORD ?? "RentrollDemo!2026";

if (!SUPABASE_URL || !ANON) {
  console.error("SUPABASE_URL and SUPABASE_ANON_KEY must be set (they are in server/.env).");
  process.exit(2);
}

const ORG_ASHGROVE = "d0000000-0000-4000-8000-00000000000a";

let passed = 0;
let failed = 0;
const failures = [];

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  ok    ${name}`);
  } else {
    failed += 1;
    failures.push({ name, detail });
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function skip(name, why) {
  console.log(`  skip  ${name} — ${why}`);
}

/**
 * Put a KNOWN confirmation code on the applicant's row.
 *
 * The code is only ever two things: a SHA-256 hash in the database and a
 * message in the applicant's inbox. A harness that goes in through the front
 * door has neither, so it stands in for the mailbox — it writes a hash it knows
 * the plaintext of, exactly as `contact-codes.test.ts` does, and then presents
 * that plaintext to the API like any applicant would.
 *
 * Everything AROUND the code still goes through the front door: the request,
 * the refusals, the single-use rule and the reply shape are all HTTP.
 *
 * Returns null when there is no database to reach — running against a deployed
 * API, for instance — and the one check that needs it is skipped rather than
 * silently passing.
 */
async function findSmokeCode(slug, email) {
  const url = process.env.DATABASE_URL;
  if (!url) return null;

  let pg;
  try {
    pg = (await import("pg")).default;
  } catch {
    return null;
  }

  const { createHash } = await import("node:crypto");
  const client = new pg.Client({
    connectionString: url.replace(/[?&]sslmode=[^&]*/g, ""),
    ssl: { rejectUnauthorized: false },
  });

  try {
    await client.connect();
    const { rows } = await client.query(
      "select id from public.properties where application_slug = $1",
      [slug],
    );
    const propertyId = rows[0]?.id;
    if (!propertyId) return null;

    const code = "424242";
    const hash = createHash("sha256").update(`${propertyId}:${code}`).digest("hex");

    const updated = await client.query(
      `update public.application_contact_codes
          set code_hash = $3, attempts = 0, consumed_at = null,
              expires_at = now() + interval '15 minutes'
        where property_id = $1 and email = $2
      returning id`,
      [propertyId, email.toLowerCase(), hash],
    );

    return updated.rowCount > 0 ? code : null;
  } catch {
    return null;
  } finally {
    await client.end().catch(() => {});
  }
}

async function signIn(email) {
  const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON, "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const body = await response.json();
  if (!response.ok) {
    // GoTrue rate-limits sign-in per IP. Running this suite several times in
    // quick succession trips it, and "429" on its own reads like a product
    // bug rather than the harness being run too often.
    const hint =
      response.status === 429
        ? "\n  GoTrue is rate-limiting sign-in. Wait a minute and run it again."
        : "";
    console.error(
      `\nSign-in failed for ${email}: ` +
        `${body.error_description ?? body.msg ?? response.status}${hint}\n`,
    );
    process.exit(2);
  }
  return body.access_token;
}

async function get(token, path) {
  const response = await fetch(`${API}${path}`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/json" },
  });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}

async function post(token, path, payload) {
  const response = await fetch(`${API}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}

async function patch(token, path, payload) {
  const response = await fetch(`${API}${path}`, {
    method: "PATCH",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}

async function putJson(token, path, payload) {
  const response = await fetch(`${API}${path}`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}

// --------------------------------------------------------------------------

console.log(`API      ${API}`);
console.log(`Supabase ${SUPABASE_URL}\n`);

// ---------------------------------------------------------------- preflight
//
// Fail with a sentence, not a stack trace.
//
// Every request below assumes the API is up. When it is not, the first fetch
// rejects, the rejection escapes top-level await, and node prints thirty lines
// of undici internals whose only actual content is ECONNREFUSED. That has cost
// more minutes than it should to read as "you forgot to start the server".

{
  const reachable = await fetch(`${API}/health/live`, {
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);

  if (!reachable) {
    console.error(
      `Cannot reach the API at ${API}.\n\n` +
        `  Start it:  cd server && npm run dev\n` +
        `  Or point this somewhere else:  API_URL=https://… npm run smoke\n`,
    );
    process.exit(2);
  }
}

// ---------------------------------------------------------------- health

{
  const live = await fetch(`${API}/health/live`)
    .then((r) => r.json())
    .catch(() => null);
  check("health/live responds ok", live?.status === "ok");

  const ready = await fetch(`${API}/health/ready`)
    .then((r) => r.json())
    .catch(() => null);
  check("health/ready reaches the database", ready?.database?.reachable === true);
}

// ---------------------------------------------------------------- unauthenticated

{
  const response = await fetch(`${API}/v1/session`);
  check(
    "an unauthenticated /v1/session is rejected",
    response.status === 401,
    `got ${response.status}`,
  );
}

// ---------------------------------------------------------------- public form
//
// The only unauthenticated write surface. Everything here runs with NO token.

console.log("\npublic application form (no login)");
{
  const bare = async (path, method = "GET", payload) => {
    const response = await fetch(`${API}${path}`, {
      method,
      headers: payload ? { "content-type": "application/json" } : {},
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  };

  const page = await bare("/v1/public/apply/lekki-phase-1");
  check("the form loads with no auth header at all", page.status === 200);
  check(
    "it is branded as the AGENT, not as Rentroll",
    page.body?.organisation?.name === "Ashgrove Estates",
  );
  check(
    "a current licence surfaces as a badge",
    page.body?.organisation?.licence?.body === "LASRERA",
  );
  check(
    "the identity step is enabled for Lagos",
    page.body?.property?.identityVerificationEnabled === true,
  );
  check("FCRA screening is NOT enabled for Lagos", page.body?.property?.screeningEnabled === false);

  const unknown = await bare("/v1/public/apply/no-such-property");
  check("an unknown slug is 404", unknown.status === 404, `got ${unknown.status}`);

  // ---------------------------------------------------------------- the code
  //
  // Starting an application requires the confirmation code sent to the address
  // being claimed. Before that gate existed, a public slug plus a guessed email
  // returned the applicant's saved answers and their resume token — so these
  // checks are the regression test for a real disclosure, not paperwork.

  const codeAsked = await bare("/v1/public/apply/lekki-phase-1/code", "POST", {
    email: "smoke-test@example.com",
  });
  check(
    "a confirmation code can be requested",
    codeAsked.status === 202,
    `got ${codeAsked.status}`,
  );
  check(
    "the code is NEVER returned over HTTP",
    !/\d{6}/.test(JSON.stringify(codeAsked.body ?? {})),
    JSON.stringify(codeAsked.body),
  );

  const unknownAddress = await bare("/v1/public/apply/lekki-phase-1/code", "POST", {
    email: `nobody-${Date.now()}@example.com`,
  });
  check(
    "an address that never applied gets an identical reply, so nothing can be enumerated",
    unknownAddress.status === codeAsked.status &&
      JSON.stringify(unknownAddress.body) === JSON.stringify(codeAsked.body),
  );

  const noCode = await bare("/v1/public/apply/lekki-phase-1/start", "POST", {
    name: "Smoke Applicant",
    email: "smoke-test@example.com",
  });
  check(
    "an application CANNOT be started without a code",
    noCode.status >= 400,
    `got ${noCode.status}`,
  );

  const wrongCode = await bare("/v1/public/apply/lekki-phase-1/start", "POST", {
    name: "Smoke Applicant",
    email: "smoke-test@example.com",
    code: "000000",
  });
  check("a wrong code is refused", wrongCode.status === 403, `got ${wrongCode.status}`);

  /**
   * The code itself is only ever a hash in the database and a message in the
   * applicant's inbox, so an end-to-end harness has to read it the way the
   * database holds it: by matching the hash the API would compute.
   */
  const code = await findSmokeCode("lekki-phase-1", "smoke-test@example.com");

  // A full round trip, then cleaned up below.
  const started = code
    ? await bare("/v1/public/apply/lekki-phase-1/start", "POST", {
        name: "Smoke Applicant",
        email: "smoke-test@example.com",
        code,
      })
    : { status: 0, body: null };
  if (code) {
    check(
      "an application can be started WITH a valid code",
      started.status === 201,
      `got ${started.status}`,
    );
  } else {
    skip(
      "an application can be started WITH a valid code",
      "no DATABASE_URL to read the code from",
    );
  }

  const id = started.body?.applicationId;
  const token = started.body?.resumeToken;
  check("a resume token is issued", typeof token === "string" && token.length >= 32);
  check("the token is NOT the application id", token !== id);

  if (id && token) {
    await bare(`/v1/public/applications/${id}`, "PATCH", {
      resumeToken: token,
      answers: { employer: "Access Bank" },
    });
    const merged = await bare(`/v1/public/applications/${id}`, "PATCH", {
      resumeToken: token,
      answers: { monthlyIncome: "940000" },
    });
    // The whole point of saving per step: a later save must not wipe an
    // earlier one, or a dropped connection costs the whole form.
    check(
      "answers MERGE across steps rather than replacing",
      merged.body?.answers?.employer === "Access Bank" &&
        merged.body?.answers?.monthlyIncome === "940000",
    );

    const early = await bare(`/v1/public/applications/${id}/submit`, "POST", {
      resumeToken: token,
    });
    check("an unfinished application cannot be submitted", early.status === 400);

    const wrongToken = await bare(`/v1/public/applications/${id}`, "PATCH", {
      resumeToken: "0".repeat(48),
      answers: { tamper: 1 },
    });
    // 404 rather than 403: a wrong token must be indistinguishable from a
    // non-existent application, so neither can be probed for.
    check(
      "a wrong resume token is 404, not 403 — nothing to probe",
      wrongToken.status === 404,
      `got ${wrongToken.status}`,
    );
  }

  // NOTE: this leaves one incomplete application for smoke-test@example.com.
  // The script talks HTTP only and there is deliberately no public delete, so
  // it cannot tidy up after itself. `npm run seed` clears it — the seed deletes
  // every application and party in the demo organisations before reinserting.
}

// ---------------------------------------------------------------- admin

console.log("\nadmin — Adaeze");
const admin = await signIn("adaeze@ashgroveestates.ng");
let adminProperties = 0;

{
  const { status, body } = await get(admin, "/v1/session");
  check(
    "session returns the user",
    status === 200 && body?.user?.email === "adaeze@ashgroveestates.ng",
  );
  check(
    "session lists both organisations (the switcher is live)",
    (body?.memberships ?? []).length === 2,
    `got ${(body?.memberships ?? []).length}`,
  );

  const properties = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/properties`);
  adminProperties = (properties.body?.properties ?? []).length;
  check("admin sees all 4 properties", adminProperties === 4, `got ${adminProperties}`);

  const first = properties.body?.properties?.[0];
  check(
    "a property carries an annualised rent roll grouped by currency",
    Array.isArray(first?.rentRoll),
  );

  if (first) {
    const detail = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/properties/${first.id}`);
    check("property detail returns 200", detail.status === 200);
    check("property detail includes a gallery", Array.isArray(detail.body?.gallery));
    check(
      "property gallery is populated by the seed",
      (detail.body?.gallery ?? []).length > 0,
      `got ${(detail.body?.gallery ?? []).length}`,
    );
    check("property detail includes units", Array.isArray(detail.body?.units));
    check(
      "units carry their own photos",
      (detail.body?.units ?? []).some((u) => (u.photos ?? []).length > 0),
    );
    check("property detail includes owners", Array.isArray(detail.body?.owners));
    check(
      "money crosses the boundary as a string, never a number",
      detail.body?.units?.[0] === undefined ||
        typeof detail.body.units[0].marketRent.amount === "string",
    );
  }

  const dashboard = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/dashboard`);
  check("dashboard returns 200", dashboard.status === 200);
  check("dashboard reports owed grouped by currency", Array.isArray(dashboard.body?.owed));
  check(
    "expiring tenancies carry a start date and timeline for the stacked bars",
    (dashboard.body?.expiringTenancies ?? []).every(
      (t) => typeof t.startDate === "string" && Array.isArray(t.timeline),
    ),
  );

  const tenancies = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/tenancies`);
  check("tenancies return 200", tenancies.status === 200);
  check("admin sees tenancies", (tenancies.body?.tenancies ?? []).length > 0);

  // The rent timeline renders in three places and each needs its segments to
  // arrive with the row rather than costing an extra request.
  const withTimeline = (tenancies.body?.tenancies ?? []).find((t) => t.timeline?.length > 0);
  check("a tenancy carries rent-timeline segments", withTimeline !== undefined);
  if (withTimeline) {
    const segment = withTimeline.timeline[0];
    check("a segment spans a real period", Boolean(segment.periodStart && segment.periodEnd));
    check(
      "a segment carries a derived status",
      ["due", "part_paid", "paid", "overdue"].includes(segment.status),
      `got ${segment.status}`,
    );
    check("segment money is a string", typeof segment.amount.amount === "string");
  }

  const firstTenancy = (tenancies.body?.tenancies ?? [])[0];
  if (firstTenancy) {
    const detail = await get(
      admin,
      `/v1/organisations/${ORG_ASHGROVE}/tenancies/${firstTenancy.id}`,
    );
    check("tenancy detail returns 200", detail.status === 200);
    check("tenancy detail returns its charges", Array.isArray(detail.body?.charges));
    check("tenancy detail returns balances per currency", Array.isArray(detail.body?.balances));

    // This was a literal `0` in the SQL, so a tenancy in arrears reported
    // "nothing outstanding" on its own page while the list showed the truth.
    const detailOutstanding = Number(detail.body?.tenancy?.outstanding?.amount ?? 0);
    const listOutstanding = Number(firstTenancy.outstanding.amount);
    check(
      "detail and list agree on what is outstanding",
      detailOutstanding === listOutstanding,
      `detail=${detailOutstanding} list=${listOutstanding}`,
    );
  }

  const charges = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/charges`);
  check("charges return 200", charges.status === 200);

  const jurisdictions = await get(admin, "/v1/reference/jurisdictions");
  check("jurisdictions return 200", jurisdictions.status === 200);
  check(
    "every jurisdiction carries a rule set or an explicit null",
    (jurisdictions.body?.jurisdictions ?? []).every((j) => "rule" in j),
  );

  for (const path of ["applications", "work-orders", "vendors", "parties", "members", "audit"]) {
    const result = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/${path}`);
    check(`${path} returns 200`, result.status === 200, `got ${result.status}`);
  }

  // ---------------------------------------------------------- work orders

  const workOrders = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/work-orders`);
  const firstWorkOrder = (workOrders.body?.workOrders ?? [])[0];
  if (firstWorkOrder) {
    const detail = await get(
      admin,
      `/v1/organisations/${ORG_ASHGROVE}/work-orders/${firstWorkOrder.id}`,
    );
    check("work order detail returns 200", detail.status === 200);
    check("work order carries its photographs", Array.isArray(detail.body?.workOrder?.photos));
    check(
      "work order carries the jurisdiction that decides entry rules",
      typeof detail.body?.workOrder?.jurisdictionCode === "string",
    );
    check("work order carries its event stream", Array.isArray(detail.body?.events));

    // Closing without evidence is the one transition the API refuses.
    const noPhotos = await post(
      admin,
      `/v1/organisations/${ORG_ASHGROVE}/work-orders/${firstWorkOrder.id}/status`,
      { status: "closed", note: "done" },
    );
    check(
      "closing a work order without a photograph is refused",
      noPhotos.status === 422,
      `got ${noPhotos.status}`,
    );
  }

  // ---------------------------------------------------------- storage

  const upload = await post(admin, `/v1/organisations/${ORG_ASHGROVE}/uploads`, {
    kind: "work-order",
    contentType: "image/jpeg",
  });
  check("an upload can be signed", upload.status === 200, `got ${upload.status}`);
  check(
    "the object key is namespaced to the organisation",
    typeof upload.body?.path === "string" && upload.body.path.startsWith(`${ORG_ASHGROVE}/`),
    `got ${upload.body?.path}`,
  );

  const badType = await post(admin, `/v1/organisations/${ORG_ASHGROVE}/uploads`, {
    kind: "work-order",
    contentType: "application/x-msdownload",
  });
  check("an executable cannot be uploaded", badType.status === 400, `got ${badType.status}`);

  // ---------------------------------------------------------- settings

  const templates = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/notification-templates`);
  check("notification templates return 200", templates.status === 200);
  check(
    "the annual-rent ladder starts at 90 days",
    (templates.body?.templates ?? []).some((t) => t.alertKey === "rent_due_90"),
  );
  check(
    "WhatsApp templates exist for the Nigerian market",
    (templates.body?.templates ?? []).some((t) => t.channel === "whatsapp"),
  );
  check(
    "SMS templates exist for the US market",
    (templates.body?.templates ?? []).some((t) => t.channel === "sms"),
  );

  const ai = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/ai-settings`);
  check("AI settings return 200", ai.status === 200);
  check(
    "all seven AI features are toggleable",
    ai.body?.settings !== undefined &&
      [
        "draftMessage",
        "applicationSummary",
        "maintenanceTriage",
        "explainClause",
        "portfolioQuery",
        "statementNotes",
        "listingDescription",
      ].every((key) => typeof ai.body.settings[key] === "boolean"),
  );

  const licences = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/licences`);
  check("licences return 200", licences.status === 200);
  check(
    "the LASRERA licence carries an expiry countdown",
    (licences.body?.licences ?? []).some((l) => typeof l.daysUntilExpiry === "number"),
  );

  // ---------------------------------------------------------- fx

  const fx = await get(admin, "/v1/reference/fx-rates");
  check("fx rates return 200", fx.status === 200);
  check(
    "a rate carries the date it was quoted",
    (fx.body?.rates ?? []).every((r) => typeof r.asOf === "string" && typeof r.rate === "string"),
  );

  const signed = await post(admin, `/v1/organisations/${ORG_ASHGROVE}/media/sign`, {
    paths: ["https://picsum.photos/seed/x/100/100", "some-other-org/work-order/a.jpg"],
  });
  check("signing returns 200", signed.status === 200);
  check(
    "an absolute URL passes through unsigned",
    signed.body?.urls?.["https://picsum.photos/seed/x/100/100"] ===
      "https://picsum.photos/seed/x/100/100",
  );
  check(
    "a path outside the organisation is dropped, not signed",
    signed.body?.urls?.["some-other-org/work-order/a.jpg"] === undefined,
  );
}

// ---------------------------------------------------------------- scoped agent

console.log("\nscoped agent — Segun (2 of 4 properties)");
{
  const agent = await signIn("segun@ashgroveestates.ng");

  const properties = await get(agent, `/v1/organisations/${ORG_ASHGROVE}/properties`);
  const count = (properties.body?.properties ?? []).length;
  check("scoped agent sees exactly 2 properties", count === 2, `got ${count}`);
  check("scope genuinely narrows the list", count < adminProperties);
  check(
    "the two are the Lagos ones",
    (properties.body?.properties ?? []).every((p) => p.jurisdictionCode === "NG-LA"),
  );

  // The regression that motivated migration 0013: a scoped agent's arrears
  // included US properties they cannot open.
  const dashboard = await get(agent, `/v1/organisations/${ORG_ASHGROVE}/dashboard`);
  const currencies = (dashboard.body?.owed ?? []).map((o) => o.currency);
  check(
    "scoped agent's arrears contain no USD (properties outside scope)",
    !currencies.includes("USD"),
    `got ${currencies.join(",") || "none"}`,
  );

  check(
    "dashboard property count matches the scoped list",
    dashboard.body?.counts?.properties === count,
    `counts.properties=${dashboard.body?.counts?.properties} list=${count}`,
  );
}

// ---------------------------------------------------------------- tenant

console.log("\ntenant — Chika (external, one tenancy)");
{
  const tenant = await signIn("chika.umeh@example.com");

  const session = await get(tenant, "/v1/session");
  check("tenant session is EXTERNAL", session.body?.user?.userClass === "EXTERNAL");

  const tenancies = await get(tenant, `/v1/organisations/${ORG_ASHGROVE}/tenancies`);
  check(
    "tenant is refused the STAFF tenancy list, absent not hidden",
    tenancies.status === 404,
    `got ${tenancies.status}`,
  );

  const properties = await get(tenant, `/v1/organisations/${ORG_ASHGROVE}/properties`);
  const visible = (properties.body?.properties ?? []).length;
  check("tenant reaches at most the property they live in", visible <= 1, `got ${visible}`);

  // The portal answers "what I owe / pay / receipts / report" in one request.
  const portal = await get(tenant, `/v1/organisations/${ORG_ASHGROVE}/portal`);
  check("the tenant portal returns 200", portal.status === 200, `got ${portal.status}`);
  check("the portal returns their own tenancy", (portal.body?.tenancies ?? []).length === 1);
  check("the portal returns what they owe", Array.isArray(portal.body?.balances));
  check("the portal returns their receipts", Array.isArray(portal.body?.payments));
  check(
    "the portal carries the AGENT's brand, not ours",
    typeof portal.body?.organisation?.name === "string",
  );

  // A tenant holds no workorder.close permission, so reporting must go through
  // the verified elevated path — and must refuse a tenancy that is not theirs.
  const foreign = await post(tenant, `/v1/organisations/${ORG_ASHGROVE}/portal/report`, {
    tenancyId: "00000000-0000-4000-8000-000000000000",
    title: "Trying someone else's tenancy",
  });
  check(
    "a tenant cannot report against a tenancy that is not theirs",
    foreign.status === 404,
    `got ${foreign.status}`,
  );
}

// ---------------------------------------------------------------- owner

console.log("\nowner — Tolu (external, US-based, owns in Lagos)");
{
  const owner = await signIn("tolu.adebayo@example.com");

  const session = await get(owner, "/v1/session");
  check("owner session is EXTERNAL", session.body?.user?.userClass === "EXTERNAL");
  // This is the ORGANISATION's reporting currency, not the person's. Ashgrove
  // operates in naira, so NGN here is correct. The owner's OWN currency (USD
  // for Tolu) lives on their party row and is served by the owner endpoint —
  // the spec's "headline figure follows their reporting currency" applies
  // there, not here.
  check(
    "membership reports the organisation's currency, not the person's",
    session.body?.memberships?.[0]?.reportingCurrency === "NGN",
    `got ${session.body?.memberships?.[0]?.reportingCurrency}`,
  );

  const properties = await get(owner, `/v1/organisations/${ORG_ASHGROVE}/properties`);
  const count = (properties.body?.properties ?? []).length;
  check("owner sees only what Ownership links to them", count > 0 && count < 4, `got ${count}`);

  // THE GAP THIS ENDPOINT EXISTS TO CLOSE: the session only ever carried the
  // organisation's currency (NGN). The owner reads in dollars.
  const portfolio = await get(owner, `/v1/organisations/${ORG_ASHGROVE}/owner`);
  check("the owner endpoint returns 200", portfolio.status === 200, `got ${portfolio.status}`);
  check(
    "the owner's OWN reporting currency is USD, not the organisation's NGN",
    portfolio.body?.owner?.reportingCurrency === "USD",
    `got ${portfolio.body?.owner?.reportingCurrency}`,
  );
  check(
    "an exchange rate is available to convert with",
    portfolio.body?.fx !== null && typeof portfolio.body?.fx?.rate === "string",
  );
  check("the rate carries the date it was quoted", typeof portfolio.body?.fx?.asOf === "string");
  check(
    "ownership share travels with each property, so co-ownership reads correctly",
    (portfolio.body?.properties ?? []).every((p) => typeof p.sharePercent === "string"),
  );
}

// -------------------------------------------------- the QA audit's findings
//
// Three defects a role-by-role QA pass found, each one invisible to every test
// that existed. All three are about what a SPECIFIC role gets from a shared
// endpoint, which is the seam this harness is for: identical URLs, different
// people, different answers.

console.log("\nQA findings — per-role answers on shared endpoints");
{
  // ---- the owner's false empty state.
  //
  // /tenancies inner-joins parties. An owner may read the tenancy rows on
  // property they own and may NOT read the tenant's party row, so the join
  // deleted every row they were entitled to and the page said "No tenancies
  // yet" to a landlord with two let properties. A refusal is the honest
  // answer; an empty list is a lie about their portfolio.
  const owner = await signIn("tolu.adebayo@example.com");
  const ownerTenancies = await get(owner, `/v1/organisations/${ORG_ASHGROVE}/tenancies`);
  check(
    "an owner is refused the staff tenancies list, not handed a false empty one",
    ownerTenancies.status === 404,
    `got ${ownerTenancies.status} with ${(ownerTenancies.body?.tenancies ?? []).length} rows`,
  );

  // The refusal is only defensible because their own screen works.
  const portfolio = await get(owner, `/v1/organisations/${ORG_ASHGROVE}/owner`);
  check(
    "and their own portfolio screen still answers",
    portfolio.status === 200 && (portfolio.body?.properties ?? []).length > 0,
    `got ${portfolio.status}`,
  );

  // ---- the caretaker's building count.
  //
  // The field screen counted buildings from /properties, which is gated on
  // property.view — a permission this role does not hold, and must not, since
  // that payload carries each property's rent roll onto a screen whose whole
  // premise is that it shows no money. The request 404'd, the page ignored it,
  // and the stat fell back to whatever the previous account had left in cache.
  const caretaker = await signIn("dan.okafor@ashgroveestates.ng");

  const denied = await get(caretaker, `/v1/organisations/${ORG_ASHGROVE}/properties`);
  check(
    "a caretaker is still refused the money-carrying property list",
    denied.status === 404,
    `got ${denied.status}`,
  );

  const mine = await get(caretaker, `/v1/organisations/${ORG_ASHGROVE}/field/properties`);
  const buildings = mine.body?.properties ?? [];
  check("the field property list answers", mine.status === 200, `got ${mine.status}`);
  check(
    "a caretaker sees their OWN two buildings, not the whole portfolio",
    buildings.length === 2,
    `got ${buildings.length}`,
  );
  check(
    "and it carries no money field of any kind",
    buildings.every(
      (b) => !Object.keys(b).some((k) => /amount|rent|currency|cost|fee|balance/i.test(k)),
    ),
    JSON.stringify(buildings[0] ?? {}),
  );
  check(
    "it carries the jurisdiction code the entry-notice rule needs",
    buildings.every((b) => typeof b.jurisdictionCode === "string" && b.jurisdictionCode !== ""),
  );

  // An unscoped role gets the whole portfolio from the same URL. Same endpoint,
  // different people, different answers — the difference IS the security story.
  const admin = await signIn("adaeze@ashgroveestates.ng");
  const all = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/field/properties`);
  check(
    "an unscoped admin sees more buildings than the scoped caretaker on the same URL",
    (all.body?.properties ?? []).length > buildings.length,
    `admin ${(all.body?.properties ?? []).length} vs caretaker ${buildings.length}`,
  );

  // ---- voiding a payment: the permission split, proved rather than documented.
  //
  // Non-mutating on purpose. requirePermission runs before the UPDATE, so an
  // agent is refused without a payment ever being touched; finance gets past
  // the permission gate and falls through to "no such payment", which is the
  // proof that the gate opened for them. Voiding a real demo payment to assert
  // the happy path would corrupt the data every other check reads.
  const nonexistent = "00000000-0000-4000-8000-0000000000ff";
  const agent = await signIn("segun@ashgroveestates.ng");
  const agentVoid = await post(
    agent,
    `/v1/organisations/${ORG_ASHGROVE}/payments/${nonexistent}/void`,
    { reason: "smoke test — must be refused before it reaches the ledger" },
  );
  check(
    "an agent records payments but is refused voiding one",
    agentVoid.status === 403,
    `got ${agentVoid.status}`,
  );

  const finance = await signIn("marissa@ashgroveestates.com");
  const financeVoid = await post(
    finance,
    `/v1/organisations/${ORG_ASHGROVE}/payments/${nonexistent}/void`,
    { reason: "smoke test — must pass the permission gate and stop at not-found" },
  );
  check(
    "finance passes the void permission gate (404 or a second-factor demand, never 403)",
    financeVoid.status === 404 || financeVoid.body?.error?.code === "mfa_required",
    `got ${financeVoid.status} / ${financeVoid.body?.error?.code}`,
  );
}

// ---------------------------------------------------------------- newer modules
//
// WHY THIS SECTION EXISTS.
//
// 0019_fillable_documents.sql was never applied — a version collision meant the
// ledger recorded a different migration under the same timestamp. Every column
// it adds was missing from the database, and GET /document-templates returned
// 500 against the live project for two weeks.
//
// Nothing caught it. Typecheck cannot: the SQL is a string. The RLS suite tests
// policies, not these routes. And smoke covered only the modules that existed
// when smoke was written.
//
// So the assertion that matters here is the dullest one available: EVERY READ
// ANSWERS 200. Not the shape of the payload, not the business rule — just that
// the route reaches its query and the query matches the schema that is actually
// deployed. That is the check that was missing, and it is cheap enough to add
// for every endpoint as soon as it is written.

console.log("\nnewer modules — every read must answer, not 500");
{
  const admin = await signIn("adaeze@ashgroveestates.ng");
  const base = `/v1/organisations/${ORG_ASHGROVE}`;

  const reads = [
    ["document templates", `${base}/document-templates`],
    ["documents", `${base}/documents`],
    ["expense categories", `${base}/expense-categories`],
    ["expenses", `${base}/expenses`],
    ["budgets", `${base}/budgets?year=2026`],
    ["income statement", `${base}/reports/income-statement?from=2026-01-01&to=2026-12-31`],
    ["rent roll", `${base}/reports/rent-roll`],
    ["conversations", `${base}/conversations`],
    ["inspections", `${base}/inspections`],
    ["notifications", `${base}/notifications`],
    ["notification health", `${base}/notifications/health`],
    ["ai drafts", `${base}/ai/drafts`],
    ["inspection checklists", `/v1/reference/inspection-checklists`],
  ];

  for (const [name, path] of reads) {
    const response = await get(admin, path);
    check(`${name} returns 200`, response.status === 200, `got ${response.status}`);
  }

  // The specific regression. document_templates is seeded with platform rows,
  // so an empty list here means the migration has gone missing again.
  const templates = await get(admin, `${base}/document-templates`);
  check(
    "document templates are actually present, not an empty list",
    (templates.body?.templates ?? []).length > 0,
    `got ${(templates.body?.templates ?? []).length}`,
  );
  check(
    "a template carries the jurisdiction whose law it is written for",
    (templates.body?.templates ?? []).every((t) => typeof t.jurisdictionCode === "string"),
  );

  // A route that rejects a malformed body with 400 has reached its validator.
  // A 500 here would mean it fell over before that.
  const preview = await post(admin, `${base}/import/tenancies/preview`, { rows: "not-an-array" });
  check(
    "import preview rejects a malformed body with 400, not 500",
    preview.status === 400,
    `got ${preview.status}`,
  );

  // Deliberately NOT calling the AI generation routes. They reach the Supabase
  // Edge Function, which costs money per call and would make this suite depend
  // on a third party being up. The drafts list above proves the module is
  // wired; ai.test.ts covers the formatting.
}

// ---------------------------------------------------------------- access on newer modules
//
// Every module added after the access layer has to obey it too, and that is
// exactly what nobody re-checks when shipping a feature.

console.log("\nnewer modules — access still applies");
{
  const tenant = await signIn("chika.umeh@example.com");
  const base = `/v1/organisations/${ORG_ASHGROVE}`;

  // A tenant is EXTERNAL. These are internal surfaces and must be refused —
  // 403 or 404, never 200.
  const forbiddenToTenant = [
    ["expenses", `${base}/expenses`],
    ["budgets", `${base}/budgets?year=2026`],
    ["income statement", `${base}/reports/income-statement?from=2026-01-01&to=2026-12-31`],
    ["rent roll", `${base}/reports/rent-roll`],
    ["ai drafts", `${base}/ai/drafts`],
  ];

  for (const [name, path] of forbiddenToTenant) {
    const response = await get(tenant, path);
    check(
      `a tenant cannot read ${name}`,
      response.status === 403 || response.status === 404,
      `got ${response.status}`,
    );
  }

  // A tenant must not reach inspections at all.
  const tenantInspections = await get(tenant, `${base}/inspections`);
  check(
    "a tenant cannot read inspections",
    tenantInspections.status === 403 || tenantInspections.status === 404,
    `got ${tenantInspections.status}`,
  );

  // But a tenant MAY read the notifications sent to them. That is deliberate —
  // notifications/routes.ts says so — and RLS decides which rows. Asserted here
  // so the intent is not "tidied away" by someone adding a user-class gate.
  const tenantNotifications = await get(tenant, `${base}/notifications`);
  check(
    "a tenant CAN read their own notification history, by design",
    tenantNotifications.status === 200,
    `got ${tenantNotifications.status}`,
  );

  // Viewing inspections is gated on inspection.record, and the demo agent role
  // does not hold it — so 404 here is the access layer working, not a bug.
  const scoped = await signIn("segun@ashgroveestates.ng");
  const agentInspections = await get(scoped, `${base}/inspections`);
  check(
    "a role without inspection.record gets 404, not 403 — absent, not hidden",
    agentInspections.status === 404,
    `got ${agentInspections.status}`,
  );
}

// ---------------------------------------------------------------- subject access
//
// The export runs as the CALLER, so row-level security decides what is in it.
// The assertion that matters is therefore not "it returned data" but "it
// returned MY data and nobody else's".

console.log("\nsubject access — a person's own copy of their data");
{
  const tenant = await signIn("chika.umeh@example.com");
  const mine = await get(tenant, "/v1/me/data-export");

  check("a tenant can export their own data", mine.status === 200, `got ${mine.status}`);
  check(
    "the export identifies the subject",
    mine.body?.subject?.email === "chika.umeh@example.com",
  );
  check("it carries their tenancy", (mine.body?.tenancies ?? []).length === 1);
  check("it carries their charges", (mine.body?.charges ?? []).length > 0);

  // Every row must belong to one of THEIR tenancies. A single foreign
  // tenancy id here would mean the export had escaped its own policies.
  const ownTenancies = new Set((mine.body?.tenancies ?? []).map((t) => t.id));
  check(
    "every charge belongs to a tenancy of theirs",
    (mine.body?.charges ?? []).every((c) => ownTenancies.has(c.tenancyId ?? c.tenancy_id)),
  );

  check(
    "the notice explains what is retained regardless of a deletion request",
    typeof mine.body?.notice === "string" && /retained/i.test(mine.body.notice),
  );

  // An owner is a different shape of person: a party record, no tenancy.
  const owner = await signIn("tolu.adebayo@example.com");
  const theirs = await get(owner, "/v1/me/data-export");
  check("an owner can export too", theirs.status === 200, `got ${theirs.status}`);
  check("an owner has no tenancy of their own", (theirs.body?.tenancies ?? []).length === 0);
  check(
    "one person's export is not another's",
    theirs.body?.subject?.email !== mine.body?.subject?.email,
  );

  // Staff export their OWN data, not the data they administer. An admin's
  // export listing every tenant's ledger would be the leak this endpoint is
  // most likely to become.
  const admin = await signIn("adaeze@ashgroveestates.ng");
  const staff = await get(admin, "/v1/me/data-export");
  check("staff can export their own data", staff.status === 200, `got ${staff.status}`);
  check(
    "an admin's export carries their memberships",
    (staff.body?.organisations ?? []).length >= 1,
  );
  check(
    "an admin's export does NOT contain the tenants they administer",
    (staff.body?.charges ?? []).length === 0 && (staff.body?.tenancies ?? []).length === 0,
  );

  const anonymous = await fetch(`${API}/v1/me/data-export`);
  check("the export requires authentication", anonymous.status === 401, `got ${anonymous.status}`);
}

// ---------------------------------------------------------------- payments
//
// No account is connected in the demo data, so these assert the SHAPE of the
// feature rather than a successful charge: who may reach the credential
// surface, and that a tenant is told the truth about whether paying online
// will work.

console.log("\npayment collection");
{
  const admin = await signIn("adaeze@ashgroveestates.ng");
  const base = `/v1/organisations/${ORG_ASHGROVE}`;

  const gateways = await get(admin, `${base}/payment-gateways`);
  check("an admin can see connected accounts", gateways.status === 200, `got ${gateways.status}`);
  check(
    "the settings screen is told whether credentials can be stored at all",
    typeof gateways.body?.encryptionConfigured === "boolean",
  );
  // A key is write-only once entered. No endpoint returns one, and this is
  // the assertion that keeps it that way.
  check(
    "no secret key is ever returned, only a hint",
    JSON.stringify(gateways.body ?? {}).includes("secretKey") === false,
  );

  const agent = await signIn("segun@ashgroveestates.ng");
  const refusedAgent = await get(agent, `${base}/payment-gateways`);
  check(
    "a role without org.settings is refused the credential surface",
    refusedAgent.status === 403,
    `got ${refusedAgent.status}`,
  );

  const tenant = await signIn("chika.umeh@example.com");
  const refusedTenant = await get(tenant, `${base}/payment-gateways`);
  check(
    "a tenant cannot reach the credential surface at all",
    refusedTenant.status === 404,
    `got ${refusedTenant.status}`,
  );

  // The tenant is told which currencies can be paid online, so the portal
  // offers the button only when it will work.
  const portal = await get(tenant, `${base}/portal`);
  check(
    "the portal tells a tenant which currencies can be paid online",
    Array.isArray(portal.body?.onlinePaymentCurrencies),
  );

  // Nothing is connected in the demo data, so collection must be refused
  // clearly rather than failing somewhere inside a provider call.
  const tenancyId = portal.body?.tenancies?.[0]?.id;
  if (tenancyId) {
    const collect = await post(tenant, `${base}/payments/collect`, {
      tenancyId,
      amount: "1000.00",
      currency: "NGN",
    });
    check(
      "collecting with no connected account is refused as unprocessable, not 500",
      collect.status === 422,
      `got ${collect.status}`,
    );
  }

  // An owner is not this tenancy's tenant. RLS narrows the lookup, so this is
  // absent rather than forbidden.
  const owner = await signIn("tolu.adebayo@example.com");
  if (tenancyId) {
    const foreign = await post(owner, `${base}/payments/collect`, {
      tenancyId,
      amount: "1000.00",
      currency: "NGN",
    });
    check(
      "nobody can start a collection against a tenancy that is not theirs",
      foreign.status === 404,
      `got ${foreign.status}`,
    );
  }

  // The webhook is unauthenticated by nature. An unsigned body must never be
  // acted on, and an unknown provider must not resolve at all.
  const unsigned = await fetch(`${API}/webhooks/payments/paystack`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ event: "charge.success", data: { reference: "rr_forged", amount: 1 } }),
  });
  const unsignedBody = await unsigned.json().catch(() => null);
  check(
    "an unsigned webhook for an unknown reference applies nothing",
    unsigned.status === 200 && unsignedBody?.applied === false,
    `got ${unsigned.status}`,
  );

  const unknownProvider = await fetch(`${API}/webhooks/payments/nonsense`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  check(
    "an unknown payment provider is 404",
    unknownProvider.status === 404,
    `got ${unknownProvider.status}`,
  );
}

// ---------------------------------------------------------------- invitations

/**
 * INVITING SOMEONE IN — the only way an account comes into existence after the
 * first administrator, who is created by scripts/provision-org.mjs.
 *
 * This section MUTATES a demo membership and restores it, because the hosted
 * GoTrue refuses to create accounts on reserved domains (example.com and
 * .invalid both come back "Email address is invalid"), so a throwaway address
 * is not available to invite. The seed's own @example.com logins exist only
 * because a SQL insert bypasses that validator. What is exercised here is the
 * "adopt an existing account" branch; the "create a new account" branch is
 * covered by the refusal assertions below, which prove no account is created
 * when the caller is not permitted one.
 *
 * Bode is chosen because he is a Portfolio Manager with no property scope, so
 * the snapshot to restore is small and the assertions about scope are about
 * rows this section created rather than rows the seed did.
 */
console.log("\ninvitations");
{
  const admin = await signIn("adaeze@ashgroveestates.ng");
  const agent = await signIn("segun@ashgroveestates.ng");
  const target = "bode@ashgroveestates.ng";

  const directoryBefore = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/members`);
  const bodeBefore = (directoryBefore.body?.members ?? []).find((m) => m.email === target);

  if (!bodeBefore) {
    skip("the invitation flow", `${target} is not a member — run \`npm run seed\``);
  } else {
    // An Agent does not hold user.invite. 403, not 404: Segun can already see
    // this organisation, so it is the capability that is being refused, not
    // the organisation's existence.
    const refused = await post(agent, `/v1/organisations/${ORG_ASHGROVE}/members`, {
      email: "someone-new@example.com",
      name: "Should Not Exist",
      roleKey: "agent",
    });
    check("an agent cannot invite", refused.status === 403, `got ${refused.status}`);

    const foreign = await post(
      admin,
      "/v1/organisations/11111111-1111-4111-8111-111111111111/members",
      {
        email: "someone-new@example.com",
        name: "Should Not Exist",
        roleKey: "agent",
      },
    );
    check(
      "inviting into an organisation you do not belong to is 404",
      foreign.status === 404,
      `got ${foreign.status}`,
    );

    const badRole = await post(admin, `/v1/organisations/${ORG_ASHGROVE}/members`, {
      email: target,
      name: "Bode Ilesanmi",
      roleKey: "sorcerer",
    });
    check("an unknown role is rejected", badRole.status === 400, `got ${badRole.status}`);

    const foreignProperty = await post(admin, `/v1/organisations/${ORG_ASHGROVE}/members`, {
      email: target,
      name: "Bode Ilesanmi",
      roleKey: "agent",
      scopePropertyIds: ["00000000-0000-4000-8000-0000000000ff"],
    });
    check(
      "a property outside the organisation is rejected",
      foreignProperty.status === 400,
      `got ${foreignProperty.status}`,
    );

    const partyOnStaff = await post(admin, `/v1/organisations/${ORG_ASHGROVE}/members`, {
      email: target,
      name: "Bode Ilesanmi",
      roleKey: "agent",
      partyId: "00000000-0000-4000-8000-0000000000ff",
    });
    check(
      "linking a person record to an internal role is rejected",
      partyOnStaff.status === 400,
      `got ${partyOnStaff.status}`,
    );

    // ---- the mutation, and its restoration
    const properties = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/properties`);
    const scopeTo = properties.body?.properties?.[0]?.id;

    const invited = await post(admin, `/v1/organisations/${ORG_ASHGROVE}/members`, {
      email: target,
      name: "Bode Ilesanmi",
      roleKey: "agent",
      title: "Smoke check",
      scopePropertyIds: scopeTo ? [scopeTo] : [],
    });
    check(
      "an existing account is added rather than re-invited",
      invited.status === 200,
      `got ${invited.status}`,
    );
    check("and no second invitation is sent", invited.body?.invitationSent === false);

    const scoped = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/members`);
    const bodeScoped = (scoped.body?.members ?? []).find((m) => m.email === target);
    check("the role is updated in place", bodeScoped?.roleKey === "agent");
    check(
      "and the property scope is exactly what was asked for",
      (bodeScoped?.scopePropertyIds ?? []).length === (scopeTo ? 1 : 0),
      `got ${JSON.stringify(bodeScoped?.scopePropertyIds)}`,
    );

    // Widening back proves the scope is REBUILT, not merged — a narrowing edit
    // that left an old property behind would silently widen access.
    const widened = await post(admin, `/v1/organisations/${ORG_ASHGROVE}/members`, {
      email: target,
      name: "Bode Ilesanmi",
      roleKey: bodeBefore.roleKey,
      ...(bodeBefore.title ? { title: bodeBefore.title } : {}),
    });
    check(
      "widening back to unrestricted succeeds",
      widened.status === 200,
      `got ${widened.status}`,
    );

    const restored = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/members`);
    const bodeAfter = (restored.body?.members ?? []).find((m) => m.email === target);
    check("the old scope rows are gone, not merely ignored", bodeAfter?.scopePropertyIds === null);
    check("and the demo membership is back as it was", bodeAfter?.roleKey === bodeBefore.roleKey);
  }
}

// ---------------------------------------------------------------- org settings

/**
 * These two write to tables that `authenticated` held no grant on until
 * migration 0025. A missing GRANT is refused by Postgres BEFORE any policy is
 * consulted, and lib/errors.ts maps that 42501 to `not_found` — so both of
 * these failed as an unexplained 404 while every permission check passed.
 * Nothing that only reads would have caught it.
 */
console.log("\norganisation settings");
{
  const admin = await signIn("adaeze@ashgroveestates.ng");
  const before = await get(admin, `/v1/organisations/${ORG_ASHGROVE}`);

  const patched = await patch(admin, `/v1/organisations/${ORG_ASHGROVE}`, {
    supportPhone: "+234 000 000 0000",
  });
  check(
    "an admin can edit the organisation profile",
    patched.status === 200,
    `got ${patched.status}`,
  );

  const restore = await patch(admin, `/v1/organisations/${ORG_ASHGROVE}`, {
    supportPhone: before.body?.supportPhone ?? null,
  });
  check("and the edit can be put back", restore.status === 200, `got ${restore.status}`);

  const licence = (before.body?.licences ?? [])[0];
  if (!licence) {
    skip("recording a licence", "the demo organisation has none");
  } else {
    const put = await putJson(admin, `/v1/organisations/${ORG_ASHGROVE}/licences`, {
      body: licence.body,
      registrationNumber: licence.registrationNumber,
      issuedOn: licence.issuedOn,
      expiresOn: licence.expiresOn,
    });
    check("an admin can record a licence registration", put.status === 200, `got ${put.status}`);
  }
}

// ---------------------------------------------------------------- cross-org

console.log("\nsales contracts, instalments and milestones");
{
  const salesTenant = await signIn("chika.umeh@example.com");

  const list = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/sales-contracts`);
  check("an admin can list sales contracts", list.status === 200, `got ${list.status}`);

  const contracts = list.body?.contracts ?? [];
  check("the seeded off-plan sale is present", contracts.length >= 1, `got ${contracts.length}`);

  const sale = contracts.find((c) => c.reference === "ASH-OFP-2026-001");
  check(
    "the price crosses the wire as a decimal string, never a float",
    typeof sale?.price?.amount === "string",
  );

  if (sale) {
    const owed = Number(sale.price.amount) - Number(sale.paid);
    check(
      "outstanding is exactly price minus what was paid",
      Math.abs(Number(sale.outstanding) - owed) < 0.005,
      `outstanding ${sale.outstanding}, price ${sale.price.amount}, paid ${sale.paid}`,
    );

    const detail = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/sales-contracts/${sale.id}`);
    check("the contract detail returns 200", detail.status === 200, `got ${detail.status}`);

    const charges = detail.body?.charges ?? [];
    const raised = charges.reduce((sum, c) => sum + Math.round(Number(c.amount.amount) * 100), 0);
    check(
      "the instalments raised sum to the contract price exactly",
      raised === Math.round(Number(sale.price.amount) * 100),
      `raised ${raised / 100} vs price ${sale.price.amount}`,
    );

    check(
      "milestones come back in construction order",
      (detail.body?.milestones ?? []).every(
        (m, i, all) => i === 0 || all[i - 1].sequence < m.sequence,
      ),
    );

    const refused = await get(
      salesTenant,
      `/v1/organisations/${ORG_ASHGROVE}/sales-contracts/${sale.id}`,
    );
    check("a tenant cannot open a sales contract", refused.status === 404, `got ${refused.status}`);
  }

  const tenantList = await get(salesTenant, `/v1/organisations/${ORG_ASHGROVE}/sales-contracts`);
  {
    const before = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/sales-contracts`);
    const target = (before.body?.contracts ?? []).find((c) => c.reference === "ASH-OFP-2026-001");

    if (target) {
      const refused = await post(
        salesTenant,
        `/v1/organisations/${ORG_ASHGROVE}/sales-contracts/${target.id}/payments`,
        { amount: "1000", receivedOn: "2026-09-01", method: "transfer", reference: "SMOKE-T" },
      );
      check(
        "a tenant cannot record a sale payment",
        refused.status === 403 || refused.status === 404,
        `got ${refused.status}`,
      );

      const saleRef = `SMOKE-SALE-${Date.now()}`;
      const paid = await post(
        admin,
        `/v1/organisations/${ORG_ASHGROVE}/sales-contracts/${target.id}/payments`,
        { amount: "14500000", receivedOn: "2026-09-01", method: "transfer", reference: saleRef },
      );
      check("a sale payment can be recorded", paid.status === 201, `got ${paid.status}`);
      check(
        "it is applied to exactly one instalment, oldest first, with nothing left over",
        paid.body?.allocated === 1 && Number(paid.body?.unallocated) === 0,
        JSON.stringify(paid.body),
      );

      const after = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/sales-contracts`);
      const now = (after.body?.contracts ?? []).find((c) => c.id === target.id);
      check(
        "outstanding falls by exactly the amount paid",
        Math.round((Number(target.outstanding) - Number(now?.outstanding)) * 100) === 1450000000,
        `${target.outstanding} -> ${now?.outstanding}`,
      );

      const rentAfter = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/dashboard`);
      check(
        "a sale payment does not move the rent arrears total",
        (rentAfter.body?.owed ?? []).some(
          (o) => o.currency === "NGN" && Number(o.amount) === 3900000,
        ),
        JSON.stringify(rentAfter.body?.owed),
      );

      const duplicate = await post(
        admin,
        `/v1/organisations/${ORG_ASHGROVE}/sales-contracts/${target.id}/payments`,
        { amount: "1", receivedOn: "2026-09-01", method: "transfer", reference: saleRef },
      );
      check(
        "the same bank reference twice is refused with a message that says why",
        duplicate.status === 409 && /same transfer/i.test(duplicate.body?.error?.message ?? ""),
        duplicate.body?.error?.message,
      );

      if (paid.body?.id) {
        const voided = await post(
          admin,
          `/v1/organisations/${ORG_ASHGROVE}/payments/${paid.body.id}/void`,
          { reason: "Smoke test cleanup" },
        );
        check("a sale payment can be voided", voided.status === 200, `got ${voided.status}`);

        const restored = await get(admin, `/v1/organisations/${ORG_ASHGROVE}/sales-contracts`);
        const back = (restored.body?.contracts ?? []).find((c) => c.id === target.id);
        check(
          "voiding restores the outstanding balance exactly",
          back?.outstanding === target.outstanding,
          `${target.outstanding} -> ${back?.outstanding}`,
        );
      }
    }
  }

  check(
    "a tenant is refused the sales list, absent not hidden",
    tenantList.status === 404,
    `got ${tenantList.status}`,
  );
}

console.log("\ncross-organisation isolation");
{
  const tenant = await signIn("chika.umeh@example.com");
  const other = await get(
    tenant,
    "/v1/organisations/d0000000-0000-4000-8000-00000000000b/properties",
  );
  check(
    "a non-member gets 403/404 for another organisation",
    other.status === 403 || other.status === 404,
    `got ${other.status}`,
  );
}

// --------------------------------------------------------------------------

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log("\nfailures:");
  for (const f of failures) console.log(`  - ${f.name}${f.detail ? ` (${f.detail})` : ""}`);
  process.exitCode = 1;
}
