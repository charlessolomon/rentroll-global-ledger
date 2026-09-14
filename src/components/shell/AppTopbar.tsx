import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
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
import { can, ROLES } from "@/lib/permissions";
import { CurrencyToggle } from "@/components/kit/CurrencyToggle";
import { useConversations, useDashboard } from "@/lib/queries";
import { formatDecimal } from "@/lib/money";

export function AppTopbar({
  title,
  subtitle,
  onOpenMenu,
  onOpenPalette,
}: {
  title: string;
  subtitle?: string | undefined;
  onOpenMenu?: () => void;
  onOpenPalette?: () => void;
}) {
  const { session, user, organisation, organisations, switchOrganisation, signOut } = useSession();
  const navigate = useNavigate();
  const role = session ? ROLES[session.membership.roleKey] : null;

  // WHAT NEEDS ATTENTION, from the record rather than from a fixture. The bell
  // showed four invented items before this; a notification that is not real is
  // worse than no bell at all, because it trains people to ignore the one that
  // is.
  const { data: dashboard } = useDashboard();
  const { data: inbox } = useConversations({ status: "open" });

  const unreadMessages = (inbox?.conversations ?? []).reduce(
    (total, conversation) => total + conversation.unreadCount,
    0,
  );

  const attention: Array<{ title: string; detail: string; to: string }> = [];

  if (unreadMessages > 0) {
    attention.push({
      title: `${unreadMessages} unread message${unreadMessages === 1 ? "" : "s"}`,
      detail: "Someone is waiting on a reply",
      to: "/app/messages",
    });
  }

  // Overdue is reported PER CURRENCY and never added across. A portfolio owing
  // ₦4,500,000 and $1,850 has two figures, not one, and a single total would
  // need a rate that belongs on a statement rather than on a bell.
  if (dashboard && can(session, "payment.view")) {
    for (const overdue of dashboard.overdue) {
      if (Number(overdue.amount) <= 0) continue;
      attention.push({
        title: `${formatDecimal(overdue.amount, overdue.currency)} overdue`,
        detail: "Past its due date and still outstanding",
        to: "/app/money",
      });
    }
  }

  if (dashboard && can(session, "tenancy.view")) {
    const expiring = dashboard.expiringTenancies.length;
    if (expiring > 0) {
      attention.push({
        title: `${expiring} tenanc${expiring === 1 ? "y" : "ies"} ending within 120 days`,
        detail: "Long enough to renew or re-let, if you start now",
        to: "/app/tenancies",
      });
    }
  }

  if (dashboard && can(session, "application.view")) {
    const applications = dashboard.counts.applications_awaiting;
    if (applications > 0) {
      attention.push({
        title: `${applications} application${applications === 1 ? "" : "s"} awaiting review`,
        detail: "An applicant is waiting on a decision",
        to: "/app/applications",
      });
    }
  }

  if (dashboard && can(session, "workorder.view")) {
    const openJobs = dashboard.counts.open_work_orders;
    if (openJobs > 0) {
      attention.push({
        title: `${openJobs} open work order${openJobs === 1 ? "" : "s"}`,
        detail: "Not yet closed out",
        to: "/app/maintenance",
      });
    }
  }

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
          onClick={onOpenPalette}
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
              {/* The dot appears only when something genuinely needs attention. */}
              {attention.length > 0 ? (
                <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-overdue" />
              ) : null}
              <span className="sr-only">
                {attention.length > 0
                  ? `${attention.length} things need attention`
                  : "Nothing needs attention"}
              </span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-80">
            <DropdownMenuLabel>Needing your attention</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {attention.length === 0 ? (
              <p className="px-2 py-3 text-sm text-muted-foreground">
                Nothing needs you right now.
              </p>
            ) : (
              attention.map((note) => (
                <DropdownMenuItem
                  key={note.title}
                  className="flex-col items-start gap-0.5 py-2"
                  onSelect={() => void navigate({ to: note.to } as never)}
                >
                  <span className="text-sm font-medium">{note.title}</span>
                  <span className="text-xs text-muted-foreground">{note.detail}</span>
                </DropdownMenuItem>
              ))
            )}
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
                  // Awaited, and its failure shown. Sign-out clears this
                  // browser first and only then asks the server to revoke the
                  // token, so the redirect is right either way — but a
                  // revocation that failed (the API answered 503 more than
                  // once during testing) is something the person signing out
                  // on a shared machine needs told, not something to walk past
                  // in silence.
                  void signOut().catch((cause: unknown) => {
                    toast.warning("Signed out on this device only", {
                      description:
                        cause instanceof Error
                          ? cause.message
                          : "We could not reach the server to end the session everywhere.",
                      duration: 10_000,
                    });
                  });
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
