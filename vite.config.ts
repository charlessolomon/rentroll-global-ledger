// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - TanStack devtools (dev-only, first), tanstackStart, viteReact, tailwindcss, tsConfigPaths,
//     nitro (build-only using cloudflare as a default target), VITE_* env injection, @ path alias,
//     React/TanStack dedupe, error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";

/**
 * TWO BUILD TARGETS, AND THE DEFAULT IS UNCHANGED.
 *
 *   npm run build          server-rendered, packaged by nitro   (Lovable, Cloudflare)
 *   npm run build:static   single-page app, plain files          (Apache, SiteGround)
 *
 * The static target is opt-in on purpose. This repository syncs to Lovable,
 * which builds it in its own sandbox and expects the nitro output; making the
 * static build the default would break that deploy silently. `build:static`
 * leaves it alone.
 *
 * Detected from npm_lifecycle_event — the name of the npm script that started
 * the build — so it needs no cross-platform env-var shim. BUILD_TARGET is
 * honoured too, for CI that calls vite directly.
 */
const STATIC =
  process.env["BUILD_TARGET"] === "static" || process.env["npm_lifecycle_event"] === "build:static";

/**
 * A STATIC BUILD MUST BE TOLD WHERE THE API IS, EXPLICITLY.
 *
 * `VITE_API_URL` is compiled into the bundle, not read at runtime, and
 * api-client.ts falls back to http://localhost:3001 when it is absent. The
 * repository's own .env sets that same localhost value for development, so a
 * `npm run build:static` with nothing passed produces a perfectly valid bundle
 * that asks every visitor's own machine for the API.
 *
 * Nothing about that failure is visible until it is uploaded and someone tries
 * to sign in, and the browser reports a connection error rather than a
 * misconfiguration. Refusing to build is the only feedback that arrives in
 * time.
 */
if (STATIC) {
  const apiUrl = process.env["VITE_API_URL"];
  if (!apiUrl || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(apiUrl)) {
    throw new Error(
      `build:static requires VITE_API_URL to be set to the deployed API's origin.\n` +
        (apiUrl
          ? `  It is currently "${apiUrl}", which points at the machine running the browser.\n`
          : `  It is not set, so the bundle would fall back to http://localhost:3001.\n`) +
        `\n  VITE_API_URL=https://your-api.onrender.com npm run build:static\n`,
    );
  }
}

export default defineConfig({
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },

    ...(STATIC
      ? {
          /**
           * SINGLE PAGE APPLICATION, PRERENDERED TO ONE HTML FILE.
           *
           * The target is Apache on shared hosting, which runs no Node process.
           * The default build emits a Cloudflare Workers module and no HTML at
           * all — every route's markup is produced at request time — so there
           * is nothing for a static host to serve.
           *
           * This costs nothing functionally: the app calls no TanStack server
           * functions. Every byte of data comes from the Fastify API over HTTP,
           * so the server render only ever produced a shell that the client
           * immediately took over.
           *
           * What it DOES cost is link previews. A crawler fetching
           * /apply/<property> now receives the shell rather than that
           * property's name and photograph, so an application link pasted into
           * WhatsApp shows a generic card instead of the unit. If that matters
           * more than the hosting choice, serve the default build from a
           * platform that runs the server bundle rather than changing this.
           */
          spa: {
            enabled: true,
            // A ROUTE, not a filename. An extension here is taken as an SSR
            // entry and the build fails with "input should not be an html
            // file". "/index" writes index.html, which Apache serves as the
            // directory index with no configuration.
            prerender: { outputPath: "/index" },
          },
        }
      : {}),
  },

  /**
   * NITRO MUST BE OFF FOR THE STATIC BUILD, and on for the default one.
   *
   * Nitro exists here to package a server for deployment. The static build
   * deploys no server, and leaving nitro on actively breaks the one step that
   * matters: TanStack Start's prerenderer derives the entry it imports from the
   * server input name — `server` becomes `dist/server/server.js` — while nitro
   * rewrites that entry to `.output/server/index.mjs`. The prerenderer then
   * fails with ERR_MODULE_NOT_FOUND and the build SUCCEEDS having emitted no
   * HTML at all, which is the dangerous part: the assets are all present,
   * index.html is not, and every URL 404s.
   *
   * `nitro: { preset: "static" }` is not the answer either — it builds an SSR
   * environment whose entry is the prerendered HTML and dies with "input should
   * not be an html file when building for SSR".
   */
  ...(STATIC ? { nitro: false as const } : {}),
});
