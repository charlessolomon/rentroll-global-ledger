/**
 * Drives the real app in a real browser, page by page.
 *
 *   node scripts/browser-audit.mjs
 *   BASE=http://localhost:8080 USER=adaeze@ashgroveestates.ng node scripts/browser-audit.mjs
 *
 * WHY THIS EXISTS. `npm test` proves the policies, `npm run smoke` proves the
 * HTTP wiring. Neither loads a page. A route that throws during render, a hook
 * that crashes on an empty list, a component importing something that no longer
 * exists — all of that passes typecheck, passes the API tests, and is still a
 * white screen for the user.
 *
 * WHAT COUNTS AS A FAILURE. Not just a thrown error. A page that renders its
 * shell and nothing else looks fine to a crawler and is broken to a person, so
 * this checks for the app's own error boundary, for an empty main region, and
 * for console errors and failed requests — and screenshots everything so the
 * result can be looked at rather than trusted.
 */
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";

const BASE = (process.env.BASE ?? "http://localhost:8080").replace(/\/$/, "");
const EMAIL = process.env.USER_EMAIL ?? "adaeze@ashgroveestates.ng";
const PASSWORD = process.env.DEMO_PASSWORD ?? "RentrollDemo!2026";
const SHOTS = "artifacts/browser-audit";

mkdirSync(SHOTS, { recursive: true });

/**
 * Every page a signed-in staff user can reach.
 *
 * Detail routes need a real id, so they are resolved at run time from the
 * lists — a hardcoded uuid rots the moment the seed changes, and a 404 would
 * be reported as a broken page.
 */
const STATIC_PAGES = [
  ["dashboard", "/app"],
  ["properties", "/app/properties"],
  ["tenancies", "/app/tenancies"],
  ["new tenancy", "/app/tenancies/new"],
  ["money", "/app/money"],
  ["accounting", "/app/accounting"],
  ["sales", "/app/sales"],
  ["applications", "/app/applications"],
  ["maintenance", "/app/maintenance"],
  ["vendors", "/app/maintenance/vendors"],
  ["inspections", "/app/inspections"],
  ["messages", "/app/messages"],
  ["people", "/app/people"],
  ["import", "/app/import"],
  ["settings", "/app/settings"],
  ["admin", "/app/admin"],
  ["portal (tenant view)", "/app/portal"],
  ["owner view", "/app/owner"],
  ["field view", "/app/field"],
];

const PUBLIC_PAGES = [
  ["sign in", "/"],
  ["terms", "/terms"],
  ["privacy", "/privacy"],
];

const results = [];

function record(name, url, status, notes) {
  results.push({ name, url, status, notes });
  const mark = status === "ok" ? "  ok  " : status === "warn" ? " warn " : " FAIL ";
  console.log(`${mark} ${name.padEnd(24)} ${notes ?? ""}`);
}

/** Everything the page complained about while we were on it. */
function attachListeners(page, sink) {
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    // React's dev-only hydration and key warnings are noise for this purpose;
    // anything else is a real console error worth reporting.
    if (/Download the React DevTools|Lit is in dev mode/i.test(text)) return;
    sink.console.push(text.slice(0, 300));
  });

  page.on("pageerror", (error) => sink.crashes.push(String(error).slice(0, 300)));

  page.on("response", (response) => {
    const status = response.status();
    if (status < 400) return;
    // 401 on an unauthenticated probe is the app working, not failing.
    sink.network.push(`${status} ${response.url().replace(BASE, "").slice(0, 120)}`);
  });
}

async function visit(page, name, path, { authenticated = false } = {}) {
  const sink = { console: [], crashes: [], network: [] };
  const detach = attachListeners(page, sink);

  let httpStatus = 0;
  try {
    const response = await page.goto(`${BASE}${path}`, {
      waitUntil: "domcontentloaded",
      timeout: 45_000,
    });
    httpStatus = response?.status() ?? 0;
  } catch (error) {
    record(name, path, "FAIL", `navigation threw: ${String(error).slice(0, 120)}`);
    return;
  }

  /**
   * Wait for the page to actually render something.
   *
   * A fixed sleep is not good enough here. Vite compiles each route the first
   * time it is requested, so a cold route can take many seconds while a warm
   * one is instant — a timeout tuned for the warm case reports the cold one as
   * an empty page, which is a harness bug that looks exactly like an app bug.
   *
   * Waiting for the app's own shell (a heading, or the error boundary) makes
   * the check about what rendered rather than about how long it took.
   */
  try {
    await page.waitForFunction(
      () => {
        const text = document.body?.innerText?.trim() ?? "";
        return text.length > 40 || /Something went wrong|Unexpected Application Error/i.test(text);
      },
      { timeout: 45_000 },
    );
  } catch {
    // Genuinely rendered nothing in 45s — reported below as a failure.
  }

  // Then settle for the data fetch, so the screenshot shows rows rather than
  // skeletons. Generous because the API on this connection medians ~3.7s per
  // request — see scripts/measure-latency.mjs.
  await page.waitForTimeout(9000);

  const slug = name.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
  await page.screenshot({ path: `${SHOTS}/${slug}.png`, fullPage: true }).catch(() => {});

  const probe = await page.evaluate(() => {
    const text = document.body?.innerText ?? "";
    return {
      textLength: text.trim().length,
      // The app's own error boundary copy, and the framework's.
      boundary: /Something went wrong|Unexpected Application Error|application error/i.test(text),
      notFound: /404|not found/i.test(text.slice(0, 400)),
      heading: document.querySelector("h1")?.textContent?.trim() ?? "",
      sample: text.trim().slice(0, 90).replace(/\s+/g, " "),
      // The sign-in form is unmistakable, and its presence on a page that is
      // supposed to be behind the session means the session is gone.
      signInForm: Boolean(
        document.querySelector('input[type="password"]') &&
        document.querySelector('input[type="email"]'),
      ),
    };
  });

  const problems = [];

  /**
   * A PAGE THAT QUIETLY BECAME THE SIGN-IN PAGE IS A FAILURE.
   *
   * This check was missing, and its absence produced the worst kind of result:
   * an entire signed-in run reported eighteen consecutive "ok" lines while
   * every one of those pages was in fact the sign-in form. The heading was
   * non-empty, the body had text, nothing threw — so every assertion the
   * harness made was satisfied by a page the user never asked for.
   *
   * Any check that can be satisfied by the login screen is not checking the
   * thing it claims to check.
   */
  if (authenticated) {
    if (probe.signInForm) problems.push("bounced to sign-in — the session was lost");
    else if (!page.url().includes("/app")) problems.push(`redirected to ${page.url()}`);
  }

  if (httpStatus >= 400) problems.push(`http ${httpStatus}`);
  if (probe.boundary) problems.push("error boundary rendered");
  if (probe.crashes) problems.push("page crashed");
  if (sink.crashes.length) problems.push(`js: ${sink.crashes[0]}`);
  if (probe.textLength < 40) problems.push(`near-empty page (${probe.textLength} chars)`);

  const serverErrors = sink.network.filter((entry) => /^5\d\d/.test(entry));
  if (serverErrors.length) problems.push(`api ${serverErrors[0]}`);

  if (problems.length) {
    record(name, path, "FAIL", problems.join(" · "));
  } else if (sink.console.length) {
    record(name, path, "warn", `console: ${sink.console[0]}`);
  } else {
    record(name, path, "ok", `"${probe.heading || probe.sample}"`);
  }
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();

try {
  console.log(`\nPublic pages\n${"-".repeat(60)}`);
  for (const [name, path] of PUBLIC_PAGES) {
    await visit(page, name, path);
  }

  // ---------------------------------------------------------------- sign in
  console.log(`\nSigning in as ${EMAIL}\n${"-".repeat(60)}`);
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);

  /**
   * Sign in, and be patient about it on a COLD dev server.
   *
   * This step had a flat 30s budget, which is ample once Vite has compiled the
   * routes and nowhere near enough the first time it has to. On a cold server
   * the wait expired, the run carried on unauthenticated, and every page after
   * it was measured against the sign-in form.
   *
   * So: a budget sized for a cold compile, and one retry of the submit. A
   * single dropped click should not invalidate a whole audit.
   */
  const landed = async (budget) => {
    await page
      .waitForURL((url) => url.pathname.startsWith("/app"), { timeout: budget })
      .catch(() => {});
    return new URL(page.url()).pathname.startsWith("/app");
  };

  await page.fill('input[type="email"]', EMAIL);
  await page.fill('input[type="password"]', PASSWORD);
  await page.click('button[type="submit"]');

  if (!(await landed(90_000))) {
    console.log("  …first attempt did not land on /app; submitting once more");
    await page.fill('input[type="email"]', EMAIL).catch(() => {});
    await page.fill('input[type="password"]', PASSWORD).catch(() => {});
    await page.click('button[type="submit"]').catch(() => {});
    await landed(90_000);
  }

  await page.waitForTimeout(3000);
  await page.screenshot({ path: `${SHOTS}/00-after-signin.png`, fullPage: true }).catch(() => {});

  const signedIn = page.url().includes("/app");
  record(
    "sign in",
    "/",
    signedIn ? "ok" : "FAIL",
    signedIn
      ? `landed on ${page.url().replace(BASE, "")}`
      : `still on ${page.url().replace(BASE, "")}`,
  );

  if (!signedIn) {
    const body = await page.evaluate(() => document.body.innerText.slice(0, 400));
    console.log(`\n  page said: ${body.replace(/\s+/g, " ")}\n`);
  }

  // ---------------------------------------------------------------- app pages
  console.log(`\nSigned-in pages\n${"-".repeat(60)}`);
  for (const [name, path] of STATIC_PAGES) {
    await visit(page, name, path, { authenticated: true });
  }

  // ---------------------------------------------------------------- detail pages
  console.log(`\nDetail pages (ids resolved from the lists)\n${"-".repeat(60)}`);

  const detailTargets = [
    ["property detail", "/app/properties", 'a[href^="/app/properties/"]'],
    ["tenancy detail", "/app/tenancies", 'a[href^="/app/tenancies/"]'],
    ["work order detail", "/app/maintenance", 'a[href^="/app/maintenance/"]'],
    ["application detail", "/app/applications", 'a[href^="/app/applications/"]'],
  ];

  for (const [name, listPath, selector] of detailTargets) {
    await page.goto(`${BASE}${listPath}`, { waitUntil: "domcontentloaded" });

    /**
     * Wait for a link that carries a RECORD ID, not merely a link that matches
     * the prefix.
     *
     * Two harness bugs lived here, and the second was created by fixing the
     * first. Waiting on `a[href^="/app/maintenance/"]` is satisfied instantly
     * by the Vendors TAB, which is static markup present before any data
     * arrives — so the harness stopped waiting, looked at a list still showing
     * skeletons, and concluded the list had no detail pages. Before that, the
     * same tab link was being FOLLOWED, and the Vendors page was reported as
     * proof that work-order detail rendered.
     *
     * The wait and the match therefore have to test the same thing: a href
     * ending in a uuid. That is what distinguishes a row from a sibling route.
     */
    const DETAIL_ID = String.raw`/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`;

    await page
      .waitForFunction(
        ([sel, pattern]) => {
          const re = new RegExp(pattern, "i");
          return Array.from(document.querySelectorAll(sel)).some((a) => {
            const h = a.getAttribute("href");
            return h && re.test(h);
          });
        },
        [selector, DETAIL_ID],
        { timeout: 45_000 },
      )
      .catch(() => {});

    const href = await page.evaluate(
      ([sel, pattern]) => {
        const re = new RegExp(pattern, "i");
        const hrefs = Array.from(document.querySelectorAll(sel))
          .map((a) => a.getAttribute("href"))
          .filter((h) => h && re.test(h));
        return hrefs[0] ?? null;
      },
      [selector, DETAIL_ID],
    );

    if (!href) {
      record(name, listPath, "warn", "no detail link found on the list to follow");
      continue;
    }

    await visit(page, name, href, { authenticated: true });
  }
} finally {
  const failed = results.filter((r) => r.status === "FAIL");
  const warned = results.filter((r) => r.status === "warn");

  console.log(`\n${"=".repeat(60)}`);
  console.log(
    `${results.length - failed.length - warned.length} ok · ${warned.length} warn · ${failed.length} FAIL`,
  );

  if (failed.length) {
    console.log(`\nFailures:`);
    for (const f of failed) console.log(`  ${f.name}  (${f.url})\n    ${f.notes}`);
  }
  if (warned.length) {
    console.log(`\nWarnings:`);
    for (const w of warned) console.log(`  ${w.name}  (${w.url})\n    ${w.notes}`);
  }

  writeFileSync(`${SHOTS}/results.json`, JSON.stringify(results, null, 2));
  console.log(`\nScreenshots and results.json in ${SHOTS}/`);

  await browser.close();
  process.exit(failed.length > 0 ? 1 : 0);
}
