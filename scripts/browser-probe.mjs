/**
 * Watches one page's network traffic and tells you what the API actually did.
 *
 *   node scripts/browser-probe.mjs /app
 *
 * The page-by-page audit answers "did it render". This answers "did the data
 * arrive", which is a different question and the one that matters when a screen
 * shows its shell and nothing else.
 */
import { chromium } from "playwright";

const BASE = (process.env.BASE ?? "http://localhost:8080").replace(/\/$/, "");
const EMAIL = process.env.USER_EMAIL ?? "adaeze@ashgroveestates.ng";
const PASSWORD = process.env.DEMO_PASSWORD ?? "RentrollDemo!2026";
const TARGET = process.argv[2] ?? "/app";

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

const calls = [];
page.on("response", async (response) => {
  const url = response.url();
  if (!/\/v1\/|\/auth\/v1\//.test(url)) return;
  calls.push({
    status: response.status(),
    url: url.replace(/^https?:\/\/[^/]+/, ""),
    ms: response.request().timing?.().responseEnd ?? 0,
  });
});

page.on("requestfailed", (request) => {
  const url = request.url();
  if (!/\/v1\//.test(url)) return;
  calls.push({
    status: "FAILED",
    url: url.replace(/^https?:\/\/[^/]+/, ""),
    error: request.failure()?.errorText,
  });
});

page.on("console", (m) => {
  if (m.type() === "error") console.log(`  console: ${m.text().slice(0, 200)}`);
});

await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
// Wait for the form to be interactive, not for a guessed number of
// milliseconds — filling a field React has not hydrated yet silently does
// nothing, and the failure then looks like a broken login rather than a
// broken script.
await page.waitForSelector('input[type="email"]', { state: "visible", timeout: 30_000 });
await page.fill('input[type="email"]', EMAIL);
await page.fill('input[type="password"]', PASSWORD);
await page.click('button[type="submit"]');

try {
  await page.waitForURL((u) => u.pathname.startsWith("/app"), { timeout: 45_000 });
  console.log(`signed in — landed on ${new URL(page.url()).pathname}`);
} catch {
  console.log(`SIGN-IN DID NOT COMPLETE — still on ${new URL(page.url()).pathname}`);
  console.log("auth traffic during the attempt:");
  for (const call of calls.filter((c) => /auth\/v1/.test(c.url))) {
    console.log(`  ${call.status}  ${call.url}`);
  }
  const shown = await page.evaluate(
    () => document.querySelector('[role="alert"]')?.textContent?.trim() ?? "(no error shown)",
  );
  console.log(`  form says: ${shown}`);
}

calls.length = 0;
console.log(`\nNavigating to ${TARGET}\n${"-".repeat(70)}`);

await page.goto(`${BASE}${TARGET}`, { waitUntil: "domcontentloaded" });

// Generously long: the point is to see what eventually happens, not to enforce
// a budget. A request still pending at the end is itself the finding.
await page.waitForTimeout(25_000);

console.log(`\nAPI calls made by this page:`);
if (calls.length === 0) console.log("  (none — the page made no API request at all)");
for (const call of calls) {
  console.log(
    `  ${String(call.status).padEnd(7)} ${call.url}${call.error ? `  ${call.error}` : ""}`,
  );
}

const state = await page.evaluate(() => {
  const text = document.body.innerText;
  return {
    chars: text.trim().length,
    // shadcn's Skeleton renders with animate-pulse; if they are still on the
    // page after twenty seconds the query never resolved.
    skeletons: document.querySelectorAll(".animate-pulse").length,
    busy: document.querySelectorAll('[aria-busy="true"]').length,
    sample: text.replace(/\s+/g, " ").slice(0, 300),
  };
});

console.log(`\nPage state after 20s:`);
console.log(`  text: ${state.chars} chars`);
console.log(`  skeletons still showing: ${state.skeletons}`);
console.log(`  aria-busy regions: ${state.busy}`);
console.log(`  content: ${state.sample}`);

await page.screenshot({ path: `artifacts/browser-audit/probe.png`, fullPage: true });
await browser.close();
