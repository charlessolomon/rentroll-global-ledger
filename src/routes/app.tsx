import { Outlet, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { Loader2 } from "lucide-react";
import { useSession } from "@/lib/session-context";
import { useSlowPending } from "@/hooks/use-slow-pending";

export const Route = createFileRoute("/app")({
  component: AppLayout,
});

/** Route guard, the second gate, after the data accessors. */
function AppLayout() {
  const { session, ready } = useSession();
  const navigate = useNavigate();
  const slow = useSlowPending(!ready);

  useEffect(() => {
    if (ready && !session) void navigate({ to: "/" });
  }, [ready, session, navigate]);

  /**
   * NOT `return null`.
   *
   * This used to render nothing at all until the session resolved, which meant
   * the entire app was a blank white page for as long as the bootstrap took —
   * and on a cold API that is several seconds with no indication that anything
   * is loading, or even that the right page was reached. A first-time visitor
   * cannot tell that from a broken deploy.
   *
   * Two distinct states, told apart by `ready`: still finding out, and settled
   * on nobody. Only the second is a redirect, and it renders quietly because
   * the navigate above is already taking the person somewhere.
   */
  if (!ready) {
    return (
      <div
        className="flex min-h-screen flex-col items-center justify-center gap-3 bg-background px-4"
        role="status"
        aria-live="polite"
      >
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden />
        <p className="text-sm text-muted-foreground">Loading your organisation…</p>
        {slow ? (
          <p className="max-w-xs text-center text-xs text-muted-foreground">
            Taking longer than usual — the server may be waking up after a quiet spell.
          </p>
        ) : null}
      </div>
    );
  }

  if (!session) return null;
  return <Outlet />;
}
