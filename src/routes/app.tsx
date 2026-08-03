import { Outlet, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { useSession } from "@/lib/session-context";

export const Route = createFileRoute("/app")({
  component: AppLayout,
});

/** Route guard — the second gate, after the data accessors. */
function AppLayout() {
  const { session } = useSession();
  const navigate = useNavigate();

  useEffect(() => {
    if (!session) void navigate({ to: "/" });
  }, [session, navigate]);

  if (!session) return null;
  return <Outlet />;
}
