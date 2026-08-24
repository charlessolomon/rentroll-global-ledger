/**
 * Checks that the photography actually loads.
 *
 * "Photography is the content" is a stated product rule — a property with no
 * cover and a unit with no gallery is why a listing gets ignored. A broken
 * <img> renders as empty space and breaks no test, so this asks the browser
 * directly what each image's natural size is: zero means it did not load.
 */
import { chromium } from "playwright";

const BASE = (process.env.BASE ?? "http://localhost:8080").replace(/\/$/, "");
const EMAIL = process.env.USER_EMAIL ?? "adaeze@ashgroveestates.ng";
const PASSWORD = process.env.DEMO_PASSWORD ?? "RentrollDemo!2026";

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

const imageFailures = [];
page.on("requestfailed", (request) => {
  if (request.resourceType() === "image") {
    imageFailures.push(`${request.failure()?.errorText}  ${request.url().slice(0, 110)}`);
  }
});
page.on("response", (response) => {
  if (response.request().resourceType() === "image" && response.status() >= 400) {
    imageFailures.push(`${response.status()}  ${response.url().slice(0, 110)}`);
  }
});

await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
await page.waitForSelector('input[type="email"]', { state: "visible", timeout: 30_000 });
await page.fill('input[type="email"]', EMAIL);
await page.fill('input[type="password"]', PASSWORD);
await page.click('button[type="submit"]');
await page.waitForURL((u) => u.pathname.startsWith("/app"), { timeout: 60_000 }).catch(() => {});

await page.goto(`${BASE}/app/properties`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(12_000);

const images = await page.evaluate(() =>
  Array.from(document.querySelectorAll("img")).map((img) => ({
    src: img.currentSrc || img.src,
    // naturalWidth is 0 for an image that failed to load or was never given a
    // src — the only reliable way to tell a broken image from a slow one.
    loaded: img.naturalWidth > 0,
    alt: img.alt?.slice(0, 40) ?? "",
  })),
);

console.log(`\n<img> elements on /app/properties: ${images.length}`);
for (const img of images) {
  console.log(`  ${img.loaded ? "loaded " : "BROKEN "} ${img.src.slice(0, 100) || "(no src)"}`);
}

console.log(`\nfailed image requests: ${imageFailures.length}`);
for (const failure of imageFailures.slice(0, 10)) console.log(`  ${failure}`);

const broken = images.filter((i) => !i.loaded).length;
console.log(`\n${images.length - broken} loaded, ${broken} broken`);

await browser.close();
