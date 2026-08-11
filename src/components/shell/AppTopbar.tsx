import { useNavigate } from "@tanstack/react-router";
import { Bell, Building, ChevronsUpDown, LogOut, Menu, Search } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import { useSession } from "@/lib/session-context";
import { ROLES } from "@/lib/permissions";
import { CurrencyToggle } from "@/components/kit/CurrencyToggle";

const NOTIFICATIONS = [
  {
    title: "Rent 12 days late at Lekki Court 4B",
    detail: "Chika Okoye, reminder last sent on WhatsApp",
  },
  { title: "Stamp duty overdue on a Lagos tenancy", detail: "Filing was due on 20 Jul 2026" },
  { title: "Tenancy ending in 46 days", detail: "Brickell 1802, notice period has started" },
  {
    title: "Emergency repair reported",
    detail: "Water leak at Adeniyi Terrace, no vendor assigned",
  },
];

export function AppTopbar({
  title,
  subtitle,
  onOpenMenu,
}: {
  title: string;
  subtitle?: string | undefined;
  onOpenMenu?: () => void;
}) {
  const { session, user, organisation, organisations, switchOrganisation, signOut } = useSession();
  const navigate = useNavigate();
  const role = session ? ROLES[session.membership.roleKey] : null;

  return (
    <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-3 border-b border-border bg-surface/85 px-4 backdrop-blur sm:gap-6 sm:px-6 lg:px-8">
      <div className="flex min-w-0 items-center gap-2">
        {onOpenMenu ? (
          <Button
            variant="outline"
            size="sm"
            className="h-9 w-9 shrink-0 p-0 lg:hidden"
            onClick={onOpenMenu}
          >
            <Menu className="h-4 w-4" />
            <span className="sr-only">Open navigation</span>
          </Button>
        ) : null}
        <div className="min-w-0">
          <h1 className="truncate text-base font-semibold sm:text-lg">{title}</h1>
          {subtitle ? <p className="truncate text-xs text-muted-foreground">{subtitle}</p> : null}
        </div>
      </div>

      <div className="flex items-center gap-2 sm:gap-3">
        <button
          type="button"
          className="focus-ringed hidden h-9 w-64 items-center gap-2 rounded-md border border-border bg-elevated px-3 text-sm text-muted-foreground transition-colors hover:border-ring/50 xl:flex"
        >
          <Search className="h-3.5 w-3.5" />
          <span className="flex-1 text-left">Search or ask…</span>
          <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[0.65rem]">
            ⌘K
          </kbd>
        </button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="relative h-9 w-9 p-0">
              <Bell className="h-4 w-4" />
              <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-overdue" />
              <span className="sr-only">Notifications</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-80">
            <DropdownMenuLabel>Needing your attention</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {NOTIFICATIONS.map((note) => (
              <DropdownMenuItem key={note.title} className="flex-col items-start gap-0.5 py-2">
                <span className="text-sm font-medium">{note.title}</span>
                <span className="text-xs text-muted-foreground">{note.detail}</span>
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => navigate({ to: "/app/settings" })}>
              Notification settings
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <div className="hidden md:block">
          <CurrencyToggle />
        </div>

        {organisations.length > 0 && organisation ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="hidden h-9 gap-2 sm:flex">
                <Building className="h-3.5 w-3.5" />
                <span className="max-w-[10rem] truncate">{organisation.name}</span>
                <ChevronsUpDown className="h-3.5 w-3.5 opacity-60" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuLabel>Organisations</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {organisations.map((org) => (
                <DropdownMenuItem key={org.id} onSelect={() => switchOrganisation(org.id)}>
                  {org.logoUrl ? (
                    <img src={org.logoUrl} alt="" className="mr-2 h-5 w-5 rounded object-cover" />
                  ) : (
                    // An organisation that has not uploaded a logo yet is a
                    // normal state, not a broken image.
                    <span
                      aria-hidden
                      className="mr-2 h-5 w-5 shrink-0 rounded"
                      style={{ backgroundColor: org.brandColor }}
                    />
                  )}
                  <span className="flex-1 truncate">{org.name}</span>
                  {org.id === organisation.id ? <Badge variant="secondary">Current</Badge> : null}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <p className="px-2 py-1.5 text-xs text-muted-foreground">
                Data never crosses organisations.
              </p>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}

        {user ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="focus-ringed flex items-center gap-2 rounded-full">
                <Avatar className="h-9 w-9">
                  <AvatarImage src={user.avatarUrl ?? undefined} alt={user.name} />
                  <AvatarFallback>{user.name.slice(0, 2)}</AvatarFallback>
                </Avatar>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuLabel className="space-y-0.5">
                <div>{user.name}</div>
                <div className="text-xs font-normal text-muted-foreground">{role?.label}</div>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  signOut();
                  void navigate({ to: "/" });
                }}
              >
                <LogOut className="mr-2 h-4 w-4" /> Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    </header>
  );
}
