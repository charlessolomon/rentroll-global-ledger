import { FlaskConical } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSession } from "@/lib/session-context";

/**
 * Development affordance only. import.meta.env.DEV means this component never
 * reaches a production bundle.
 *
 * WHAT THIS NO LONGER DOES, AND WHY
 *
 * It used to sign in as ANY user in the seed data, which worked because the
 * session was a userId in localStorage. With real authentication it cannot,
 * and it must not: impersonation decided in the browser is exactly the hole
 * the four access-control layers exist to close. A client that could choose
 * whose data it sees would make every policy behind it decorative.
 *
 * What remains is honest — switching between the organisations the signed-in
 * person ACTUALLY belongs to, which is a real product feature (a person may
 * consult for several agencies) and is validated server-side on every request.
 *
 * To exercise another role, sign in as someone who holds it. Seed accounts for
 * that live in supabase/seed.sql and exist only in local databases.
 */
export function DevRoleSwitcher() {
  const { session, membership, organisations, organisation, switchOrganisation } = useSession();
  if (!import.meta.env.DEV) return null;
  if (!session || !membership) return null;

  return (
    <div className="fixed bottom-4 right-4 z-50">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="focus-ringed flex items-center gap-2 rounded-full border border-border bg-elevated px-3 py-2 text-xs font-medium shadow-lift"
          >
            <FlaskConical className="h-3.5 w-3.5 text-accent-brass" />
            Dev: {membership.roleLabel}
            {membership.scopePropertyIds
              ? ` · ${membership.scopePropertyIds.length} properties`
              : " · all properties"}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="top" className="w-80">
          <DropdownMenuLabel>
            Signed in as {membership.roleLabel}
            <span className="mt-1 block text-[0.7rem] font-normal text-muted-foreground">
              Roles come from the server. Sign in as another account to change one.
            </span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          {organisations.map((org) => (
            <DropdownMenuItem
              key={org.id}
              onSelect={() => switchOrganisation(org.id)}
              className="gap-2"
            >
              <span
                aria-hidden
                className="h-6 w-6 shrink-0 rounded"
                style={{ backgroundColor: org.brandColor }}
              />
              <span className="flex-1 truncate">
                {org.name}
                <span className="block text-[0.7rem] text-muted-foreground">
                  {org.jurisdictions.join(", ") || "no jurisdictions"} · {org.reportingCurrency}
                </span>
              </span>
              {organisation?.id === org.id ? <Badge variant="secondary">Active</Badge> : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
