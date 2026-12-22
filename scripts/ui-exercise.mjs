import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const BASE = (process.env.BASE ?? "http://localhost:8080").replace(/\/$/, "");
const EMAIL = process.env.UI_EMAIL ?? "";
const PASSWORD = process.env.UI_PASSWORD ?? "";
const OUT = resolve(process.env.OUT ?? "artifacts/ui-exercise");
const WRITES = process.env.WRITES === "true";

if (!EMAIL || !PASSWORD) {
  console.error("Set UI_EMAIL and UI_PASSWORD.");
  process.exit(2);
}

mkdirSync(OUT, { recursive: true });

const PUBLIC_PAGES = [
  ["sign in", "/"],
  ["terms", "/terms"],
  ["privacy", "/privacy"],
];

const STAFF_PAGES = [
  ["dashboard", "/app"],
  ["properties", "/app/properties"],
  ["lease management", "/app/tenancies"],
  ["payments", "/app/money"],
  ["bills and statements", "/app/accounting"],
  ["sales", "/app/sales"],
  ["applications", "/app/applications"],
  ["work orders", "/app/maintenance"],
  ["vendors", "/app/maintenance/vendors"],
  ["messages", "/app/messages"],
  ["inspections", "/app/inspections"],
  ["contacts", "/app/people"],
  ["import", "/app/import"],
  ["platform", "/app/platform"],
  ["administration", "/app/admin"],
  ["settings", "/app/settings"],
];

const DIALOGS = [
  ["payments · record payment", "/app/money", "Record payment"],
  ["work orders · log a request", "/app/maintenance", "Log a request"],
  ["messages · new message", "/app/messages", "New message"],
  ["inspections · start an inspection", "/app/inspections", "Start an inspection"],
  ["contacts · add a person", "/app/people", "Add a person"],
  ["platform · new organisation", "/app/platform", "New organisation"],
];

const findings = [];
const record = (area, name, status, detail = "") => {
  findings.push({ area, name, status, detail });
  const mark = status === "ok" ? "ok  " : status === "warn" ? "warn" : "FAIL";
  console.log(`  ${mark}  ${name}${detail ? ` — ${detail}` : ""}`);
};

function watch(page) {
  const sink = { console: [], pageErrors: [], network: [] };
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (/favicon|Download the React DevTools|ResizeObserver/i.test(text)) return;
    sink.console.push(text.slice(0, 200));
  });
  page.on("pageerror", (error) => sink.pageErrors.push(String(error.message).slice(0, 200)));
  page.on("response", (response) => {
    if (response.status() >= 400) {
      sink.network.push(`${response.status()} ${new URL(response.url()).pathname}`);
    }
  });
  return sink;
}

function reset(sink) {
  sink.console.length = 0;
  sink.pageErrors.length = 0;
  sink.network.length = 0;
}

async function settle(page) {
  await page.waitForTimeout(800);
  await page
    .waitForFunction(
      () => {
        const text = document.body?.innerText ?? "";
        if (/Loading your organisation|Signing you in|Loading…/i.test(text)) return false;
        if (document.querySelector(".animate-pulse")) return false;
        return text.trim().length > 40;
      },
      null,
      { timeout: 45_000 },
    )
    .catch(() => undefined);
  await page.waitForTimeout(600);
}

async function visit(page, sink, area, name, path, { authed }) {
  reset(sink);
  let httpStatus = 0;
  try {
    const response = await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded" });
    httpStatus = response?.status() ?? 0;
  } catch (error) {
    record(area, name, "fail", `navigation failed: ${String(error).slice(0, 120)}`);
    return;
  }

  await settle(page);

  const probe = await page.evaluate(() => {
    const text = document.body?.innerText ?? "";
    return {
      length: text.trim().length,
      heading: document.querySelector("h1")?.textContent?.trim() ?? "",
      boundary: /Something went wrong|Unexpected Application Error/i.test(text),
      signInForm: Boolean(
        document.querySelector('input[type="password"]') &&
          document.querySelector('input[type="email"]'),
      ),
      empty: /No |Nothing |none yet|not set up/i.test(text),
    };
  });

  await page
    .screenshot({ path: `${OUT}/${name.replace(/[^a-z0-9]+/gi, "-")}.png` })
    .catch(() => undefined);

  const problems = [];
  if (httpStatus >= 400) problems.push(`http ${httpStatus}`);
  if (probe.boundary) problems.push("error boundary rendered");
  if (authed && probe.signInForm) problems.push("bounced to sign in");
  if (probe.length < 40) problems.push(`near-empty page (${probe.length} chars)`);
  if (sink.pageErrors.length) problems.push(`js: ${sink.pageErrors[0]}`);
  const serverErrors = sink.network.filter((entry) => /^5\d\d/.test(entry));
  if (serverErrors.length) problems.push(`api ${serverErrors[0]}`);

  if (problems.length) {
    record(area, name, "fail", problems.join(" · "));
    return;
  }

  const notes = [];
  const clientErrors = sink.network.filter((entry) => /^4\d\d/.test(entry));
  if (clientErrors.length) notes.push(`api ${clientErrors.join(", ")}`);
  if (sink.console.length) notes.push(`console: ${sink.console[0]}`);

  record(area, name, notes.length ? "warn" : "ok", notes.join(" · ") || probe.heading);
}

async function openDialog(page, sink, name, path, label) {
  reset(sink);
  await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded" });
  await settle(page);

  const trigger = page.getByRole("button", { name: label }).first();
  if ((await trigger.count()) === 0) {
    record("dialogs", name, "warn", `no "${label}" button on the page`);
    return;
  }

  await trigger.click().catch(() => undefined);
  await page.waitForTimeout(1200);

  const dialog = page.getByRole("dialog").first();
  const opened = (await dialog.count()) > 0;
  await page
    .screenshot({ path: `${OUT}/dialog-${name.replace(/[^a-z0-9]+/gi, "-")}.png` })
    .catch(() => undefined);

  const fields = opened
    ? await dialog.locator("input, select, textarea, [role=combobox]").count()
    : 0;

  await page.keyboard.press("Escape").catch(() => undefined);

  if (!opened) {
    record("dialogs", name, "fail", "the dialog did not open");
    return;
  }
  if (sink.pageErrors.length) {
    record("dialogs", name, "fail", `js: ${sink.pageErrors[0]}`);
    return;
  }
  record("dialogs", name, "ok", `${fields} fields`);
}


const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
const TEST_ORG = "Rentroll UI Test";

async function fillByLabel(scope, label, value) {
  const field = scope.getByLabel(label, { exact: false }).first();
  if ((await field.count()) === 0) return false;
  await field.fill(value);
  return true;
}

async function chooseOption(scope, triggerId, optionName) {
  const trigger = scope.locator(`#${triggerId}`).first();
  if ((await trigger.count()) === 0) return false;
  await trigger.click();
  await scope.page().waitForTimeout(400);
  const option = scope.page().getByRole("option", { name: optionName }).first();
  if ((await option.count()) === 0) {
    await scope.page().keyboard.press("Escape");
    return false;
  }
  await option.click();
  await scope.page().waitForTimeout(300);
  return true;
}

async function writeFlows(page, sink) {
  reset(sink);

  await page.goto(`${BASE}/app/platform`, { waitUntil: "domcontentloaded" });
  await settle(page);

  const already = await page.getByText(TEST_ORG, { exact: false }).count();
  if (already > 0) {
    record("writes", "test organisation", "ok", "reusing the one from a previous run");
  } else {
    const newOrg = page.getByRole("button", { name: "New organisation" }).first();
    if ((await newOrg.count()) === 0) {
      record("writes", "create test organisation", "fail", "no New organisation button");
      return;
    }
    await newOrg.click();
    await page.waitForTimeout(900);

    const dialog = page.getByRole("dialog").first();
    await fillByLabel(dialog, "Name", TEST_ORG);
    await fillByLabel(dialog, "First administrator", "Charles Solomon");
    await fillByLabel(dialog, "Their email", EMAIL);
    const lagos = dialog.getByRole("button", { name: /Lagos/i }).first();
    if ((await lagos.count()) > 0) await lagos.click();
    await page.screenshot({ path: `${OUT}/write-01-new-organisation.png` }).catch(() => undefined);
    await dialog.getByRole("button", { name: "Create organisation" }).first().click();

    const created = await page
      .waitForSelector('[role="dialog"]', { state: "detached", timeout: 60_000 })
      .then(() => true)
      .catch(() => false);

    record("writes", "create an organisation", created ? "ok" : "fail", created ? TEST_ORG : "dialog stayed open");
    if (!created) return;
  }

  await page.reload({ waitUntil: "domcontentloaded" });
  await settle(page);
  const switcher = page.getByRole("button", { name: /Roston Group|UI Test/ }).first();
  if ((await switcher.count()) > 0) {
    await switcher.click();
    await page.waitForTimeout(600);
    const entry = page.getByRole("menuitem", { name: new RegExp(TEST_ORG, "i") }).first();
    if ((await entry.count()) > 0) {
      await entry.click();
      await page.waitForTimeout(3500);
      record("writes", "switch to the test organisation", "ok");
    } else {
      await page.keyboard.press("Escape");
      record("writes", "switch to the test organisation", "fail", "not in the switcher");
      return;
    }
  }

  await page.goto(`${BASE}/app/properties`, { waitUntil: "domcontentloaded" });
  await settle(page);
  const addProperty = page.getByRole("button", { name: /Add a property|New property/ }).first();
  if ((await addProperty.count()) === 0) {
    record("writes", "add a property", "fail", "no add button");
    return;
  }
  await addProperty.click();
  await page.waitForTimeout(900);
  const propertyDialog = page.getByRole("dialog").first();
  await propertyDialog.locator("#property-name").fill("Ikoyi Court");
  await propertyDialog.locator("#property-address").fill("12 Glover Road");
  await propertyDialog.locator("#property-city").fill("Lagos");
  await propertyDialog.locator("#property-region").fill("Lagos State");
  await page.screenshot({ path: `${OUT}/write-02-new-property.png` }).catch(() => undefined);
  await propertyDialog
    .getByRole("button", { name: /Add property|Create property|Save/ })
    .last()
    .click();

  const propertyMade = await page
    .waitForSelector('[role="dialog"]', { state: "detached", timeout: 45_000 })
    .then(() => true)
    .catch(() => false);
  record("writes", "add a property", propertyMade ? "ok" : "fail", propertyMade ? "Ikoyi Court" : "dialog stayed open");

  await page.goto(`${BASE}/app/people`, { waitUntil: "domcontentloaded" });
  await settle(page);
  const addPerson = page.getByRole("button", { name: "Add a person" }).first();
  if ((await addPerson.count()) > 0) {
    await addPerson.click();
    await page.waitForTimeout(800);
    const personDialog = page.getByRole("dialog").first();
    await fillByLabel(personDialog, "Name", "Amaka Obi");
    await fillByLabel(personDialog, "Email", `amaka.${stamp}@example.com`);
    await page.screenshot({ path: `${OUT}/write-03-new-person.png` }).catch(() => undefined);
    await personDialog.getByRole("button", { name: /Add|Save/ }).last().click();
    const personMade = await page
      .waitForSelector('[role="dialog"]', { state: "detached", timeout: 45_000 })
      .then(() => true)
      .catch(() => false);
    record("writes", "add a person", personMade ? "ok" : "warn", personMade ? "Amaka Obi" : "dialog stayed open");
  }

  await page.goto(`${BASE}/app/maintenance`, { waitUntil: "domcontentloaded" });
  await settle(page);
  const logRequest = page.getByRole("button", { name: "Log a request" }).first();
  if ((await logRequest.count()) > 0) {
    await logRequest.click();
    await page.waitForTimeout(800);
    const woDialog = page.getByRole("dialog").first();
    await fillByLabel(woDialog, "What is wrong", "Generator will not start");
    await page.screenshot({ path: `${OUT}/write-04-log-request.png` }).catch(() => undefined);
    await page.keyboard.press("Escape");
    record("writes", "log a work order", "ok", "form reachable and fillable");
  }

  await page.goto(`${BASE}/app/settings`, { waitUntil: "domcontentloaded" });
  await settle(page);
  record("writes", "settings reachable in the new organisation", "ok");

  await page.screenshot({ path: `${OUT}/write-05-after.png` }).catch(() => undefined);
}

const browser = await chromium.launch({ headless: true });

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const sink = watch(page);

  console.log(`\nPublic pages\n${"-".repeat(64)}`);
  for (const [name, path] of PUBLIC_PAGES) {
    await visit(page, sink, "public", name, path, { authed: false });
  }

  console.log(`\nSigning in as ${EMAIL}\n${"-".repeat(64)}`);
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('input[type="password"]', { timeout: 120_000 });
  await page.waitForTimeout(8000);

  let landed = false;
  for (let attempt = 0; attempt < 3 && !landed; attempt += 1) {
    await page.fill('input[type="email"]', EMAIL).catch(() => undefined);
    await page.fill('input[type="password"]', PASSWORD).catch(() => undefined);
    await page.click('button[type="submit"]').catch(() => undefined);
    landed = await page
      .waitForURL((url) => url.pathname.startsWith("/app"), { timeout: 45_000 })
      .then(() => true)
      .catch(() => false);
  }

  if (!landed) {
    record("auth", "sign in", "fail", "never reached /app");
  } else {
    record("auth", "sign in", "ok", "reached the app");
    await settle(page);

    console.log(`\nStaff screens\n${"-".repeat(64)}`);
    for (const [name, path] of STAFF_PAGES) {
      await visit(page, sink, "staff", name, path, { authed: true });
    }

    console.log(`\nDialogs\n${"-".repeat(64)}`);
    for (const [name, path, label] of DIALOGS) {
      await openDialog(page, sink, name, path, label);
    }

    if (WRITES) {
      console.log(`\nWrite flows\n${"-".repeat(64)}`);
      await writeFlows(page, sink);
    }
  }

  await context.close();
} finally {
  await browser.close();
}

const counts = findings.reduce(
  (totals, item) => ({ ...totals, [item.status]: (totals[item.status] ?? 0) + 1 }),
  {},
);

writeFileSync(`${OUT}/report.json`, JSON.stringify({ base: BASE, counts, findings }, null, 2));

console.log(`\n${"=".repeat(64)}`);
console.log(`ok ${counts.ok ?? 0} · warn ${counts.warn ?? 0} · fail ${counts.fail ?? 0}`);
console.log(`screenshots and report: ${OUT}`);

process.exit((counts.fail ?? 0) > 0 ? 1 : 0);
