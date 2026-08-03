import { Outlet, createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/app/tenancies")({
  component: () => <Outlet />,
});
