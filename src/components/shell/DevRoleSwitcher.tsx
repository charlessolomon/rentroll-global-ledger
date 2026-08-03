import { FlaskConical } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { listUsers, listMembershipsForUser, getOrganisation } from "@/data";
import { ROLES } from "@/lib/permissions";
import { useSession } from "@/lib/session-context";

/**
 * Development affordance only. import.meta.env.DEV means this component and its
 * data never reach a production bundle.
 */
export function DevRoleSwitcher() {
  const { session, signIn } = useSession();
  if (!import.meta.env.DEV) return null;

  const candidates = listUsers().flatMap((user) =>
    listMembershipsForUser(user.id).map((membership) => ({ user, membership })),
  );

  return (
    <div className="fixed bottom-4 right-4 z-50">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="focus-ringed flex items-center gap-2 rounded-full border border-border bg-elevated px-3 py-2 text-xs font-medium shadow-lift"
          >
            <FlaskConical className="h-3.5 w-3.5 text-accent-brass" />
            Dev: {session ? ROLES[session.membership.roleKey].label : "signed out"}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="top" className="w-80">
          <DropdownMenuLabel>Sign in as (development only)</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {candidates.map(({ user, membership }) => (
            <DropdownMenuItem
              key={membership.id}
              onSelect={() => signIn(user.id, membership.organisationId)}
              className="gap-2"
            >
              <img src={user.avatarUrl} alt="" className="h-6 w-6 rounded-full object-cover" />
              <span className="flex-1 truncate">
                {user.name}
                <span className="block text-[0.7rem] text-muted-foreground">
                  {ROLES[membership.roleKey].label} · {getOrganisation(membership.organisationId)?.name}
                  {membership.scopePropertyIds ? ` · ${membership.scopePropertyIds.length} properties` : ""}
                </span>
              </span>
              {session?.membership.id === membership.id ? <Badge variant="secondary">Active</Badge> : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
