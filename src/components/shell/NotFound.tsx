import { Link } from "@tanstack/react-router";

/**
 * THE 404.
 *
 * Shared rather than defined inline on the root route, because the root's
 * `notFoundComponent` only covers not-founds raised at the root. A miss under a
 * layout route — `/app/administration`, say — is resolved against the deepest
 * route that matched, and with nothing registered there the router falls back
 * to its own unstyled "Not Found" string. Registering this as the router's
 * `defaultNotFoundComponent` as well as the root's makes every miss, at every
 * depth, land on a branded page with a way back into the app.
 */
export function NotFound() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Link
            to="/app"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Back to the dashboard
          </Link>
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}
