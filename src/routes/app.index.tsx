import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/shell/AppShell";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  listApplications, listComplianceTasks, listProperties, listTenancies, listUnits, listWorkOrders,
} from "@/data";
import { ROLES } from "@/lib/permissions";
import { useSession } from "@/lib/session-context";

export const Route = createFileRoute("/app/")({
  head: () => ({
    meta: [
      { title: "Dashboard — Rentroll" },
      { name: "description", content: "Portfolio overview: money owed, expiring tenancies, work orders and compliance." },
      { property: "og:title", content: "Dashboard — Rentroll" },
      { property: "og:description", content: "Portfolio overview across Nigerian and US properties." },
    ],
  }),
  component: Dashboard,
});

function Dashboard() {
  const { session, organisation } = useSession();
  const role = session ? ROLES[session.membership.roleKey] : null;

  const counts = [
    { label: "Properties", value: listProperties(session).length },
    { label: "Units", value: listUnits(session).length },
    { label: "Tenancies", value: listTenancies(session).length },
    { label: "Applications", value: listApplications(session).length },
    { label: "Open work orders", value: listWorkOrders(session).filter((w) => w.status !== "closed").length },
    { label: "Compliance items", value: listComplianceTasks(session).length },
  ];

  return (
    <AppShell title="Dashboard" subtitle={organisation ? `${organisation.name} · ${role?.label}` : undefined}>
      <div className="grid grid-cols-3 gap-4">
        {counts.map((item) => (
          <Card key={item.label} className="plate border-0">
            <CardHeader className="pb-2">
              <CardTitle className="text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
                {item.label}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="tabular font-display text-3xl font-semibold">{item.value}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card className="mt-6 plate border-0">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            Stage 1 shell
            <Badge variant="secondary">Scaffold</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          These counts come straight from the scoped data accessors, so they already reflect this
          user's organisation, relationships and property scope. The manager dashboard proper arrives
          in Stage 2 alongside Properties.
        </CardContent>
      </Card>
    </AppShell>
  );
}
