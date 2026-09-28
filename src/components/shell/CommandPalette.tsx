import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import {
  Banknote,
  Building2,
  ClipboardCheck,
  ClipboardList,
  FileText,
  Gauge,
  Hammer,
  MessageSquare,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { Button } from "@/components/ui/button";
import { Pill } from "@/components/kit/Pill";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useSession } from "@/lib/session-context";
import { can } from "@/lib/permissions";
import {
  useProperties,
  usePortfolioQuery,
  useTenancies,
  type PortfolioFilter,
} from "@/lib/queries";
import { CYCLE_LABEL, formatDecimal } from "@/lib/money";
import { formatDate } from "@/lib/portfolio";
import type { Permission } from "@/types";

/**
 * COMMAND PALETTE — Cmd+K.
 *
 * Two things in one surface, because they are the same intent at different
 * levels of precision:
 *
 *   JUMP — a property, a tenancy, a screen. Typed and gone in two seconds.
 *
 *   ASK — a plain-language question about the portfolio, answered with a
 *   FILTERED TABLE whose filters are shown as removable chips.
 *
 * The chips are the honest part. A question the parser only half understood
 * produces a table narrowed by exactly the conditions on screen, and removing
 * one widens the result. Nothing is filtered by a condition the reader cannot
 * see and cannot undo — which is the difference between a useful answer and a
 * confidently wrong one.
 */

interface Destination {
  to: string;
  label: string;
  icon: typeof Gauge;
  permission: Permission;
  keywords: string;
}

const DESTINATIONS: Destination[] = [
  {
    to: "/app",
    label: "Dashboard",
    icon: Gauge,
    permission: "property.view",
    keywords: "home overview",
  },
  {
    to: "/app/properties",
    label: "Properties",
    icon: Building2,
    permission: "property.view",
    keywords: "buildings units",
  },
  {
    to: "/app/tenancies",
    label: "Lease Management",
    icon: ClipboardList,
    permission: "tenancy.view",
    keywords: "tenancies leases tenants",
  },
  {
    to: "/app/money",
    label: "Payments",
    icon: Banknote,
    permission: "payment.view",
    keywords: "money charges payments rent arrears balance due",
  },
  {
    to: "/app/applications",
    label: "Applications",
    icon: FileText,
    permission: "application.view",
    keywords: "applicants screening",
  },
  {
    to: "/app/maintenance",
    label: "Work Orders",
    icon: Hammer,
    permission: "workorder.view",
    keywords: "maintenance repairs work orders vendors",
  },
  {
    to: "/app/messages",
    label: "Messages",
    icon: MessageSquare,
    permission: "message.view",
    keywords: "chat inbox conversations",
  },
  {
    to: "/app/inspections",
    label: "Move-in/Move-out Inspections",
    icon: ClipboardCheck,
    permission: "inspection.record",
    keywords: "inspections move in move out checklist condition report",
  },
  {
    to: "/app/people",
    label: "Contacts",
    icon: Users,
    permission: "property.view",
    keywords: "people tenants owners vendors contacts",
  },
  {
    to: "/app/admin",
    label: "Administration",
    icon: ShieldCheck,
    permission: "org.settings",
    keywords: "users roles audit",
  },
  {
    to: "/app/settings",
    label: "Settings",
    icon: Settings,
    permission: "org.settings",
    keywords: "fees templates ai notifications",
  },
];

export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const { session } = useSession();
  const [query, setQuery] = useState("");

  // Loaded only while the palette is open — a keyboard shortcut nobody pressed
  // should not have cost two requests on every page.
  const { data: propertyData } = useProperties();
  const { data: tenancyData } = useTenancies();

  const ask = usePortfolioQuery();
  const [filters, setFilters] = useState<PortfolioFilter[] | null>(null);

  const properties = open ? (propertyData?.properties ?? []) : [];
  const tenancies = open ? (tenancyData?.tenancies ?? []) : [];

  const destinations = useMemo(
    () => DESTINATIONS.filter((destination) => can(session, destination.permission)),
    [session],
  );

  const go = (to: string, params?: Record<string, string>) => {
    onOpenChange(false);
    setQuery("");
    setFilters(null);
    ask.reset();
    void navigate({ to, ...(params ? { params } : {}) } as never);
  };

  const canAsk = can(session, "ai.use") && can(session, "tenancy.view");
  const trimmed = query.trim();

  // A question, not a name: more than a couple of words, or an obvious
  // interrogative. Below that threshold the palette stays a jump list, which is
  // what it is used for ninety per cent of the time.
  const looksLikeQuestion =
    trimmed.length > 12 && /\s/.test(trimmed.trim()) && trimmed.split(/\s+/).length >= 3;

  const runAsk = () => {
    if (!canAsk || trimmed.length === 0) return;
    setFilters(null);
    ask.mutate({ question: trimmed });
  };

  const removeFilter = (index: number) => {
    const current = filters ?? ask.data?.filters ?? [];
    const next = current.filter((_item, position) => position !== index);
    setFilters(next);
    ask.mutate({ filters: next });
  };

  const activeFilters = filters ?? ask.data?.filters ?? [];
  const results = ask.data;

  return (
    <CommandDialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          setQuery("");
          setFilters(null);
          ask.reset();
        }
      }}
    >
      <CommandInput
        value={query}
        onValueChange={setQuery}
        placeholder={canAsk ? "Search, or ask about the portfolio…" : "Search…"}
        onKeyDown={(event) => {
          // Enter runs the question when one has been typed, rather than
          // opening whatever cmdk happens to have highlighted.
          if (event.key === "Enter" && looksLikeQuestion && canAsk && !results) {
            event.preventDefault();
            runAsk();
          }
        }}
      />

      <CommandList className="max-h-[28rem]">
        {results ? (
          <div className="p-3">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <Pill tone="info">
                <Sparkles className="h-3 w-3" aria-hidden />
                AI-drafted filter
              </Pill>
              {activeFilters.map((filter, index) => (
                <button
                  key={`${filter.field}-${index}`}
                  type="button"
                  onClick={() => removeFilter(index)}
                  className="focus-ringed inline-flex items-center gap-1 rounded-full bg-secondary px-2.5 py-1 text-xs font-medium text-secondary-foreground transition-colors hover:bg-muted"
                >
                  {filter.label}
                  <X className="h-3 w-3" aria-hidden />
                  <span className="sr-only">Remove this filter</span>
                </button>
              ))}
              <Button
                variant="ghost"
                size="sm"
                className="h-7"
                onClick={() => {
                  setFilters(null);
                  ask.reset();
                }}
              >
                Start again
              </Button>
            </div>

            <p className="mb-3 text-xs text-muted-foreground">{results.explanation}</p>

            {ask.isPending ? (
              <Skeleton className="h-32 w-full rounded-lg" />
            ) : results.rows.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
                Nothing matches all of those filters. Remove one to widen it.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Tenant</TableHead>
                      <TableHead>Where</TableHead>
                      <TableHead className="text-right">Rent</TableHead>
                      <TableHead>Ends</TableHead>
                      <TableHead className="text-right">Outstanding</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {results.rows.map((row) => (
                      <TableRow
                        key={row.id}
                        className="cursor-pointer"
                        onClick={() => go("/app/tenancies/$tenancyId", { tenancyId: row.id })}
                      >
                        <TableCell className="text-sm font-medium">{row.tenantName}</TableCell>
                        <TableCell className="text-sm">
                          {[row.unitLabel, row.propertyName].filter(Boolean).join(", ")}
                        </TableCell>
                        <TableCell className="tabular text-right text-sm">
                          {formatDecimal(row.rent.amount, row.rent.currency)}
                          <span className="block text-xs text-muted-foreground">
                            {CYCLE_LABEL[row.rentCycle]}
                          </span>
                        </TableCell>
                        <TableCell className="tabular text-sm">
                          {formatDate(row.endDate)}
                          <span className="block text-xs text-muted-foreground">
                            {row.daysRemaining} days
                          </span>
                        </TableCell>
                        <TableCell className="tabular text-right text-sm">
                          {formatDecimal(row.outstanding.amount, row.outstanding.currency)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}

            {results.truncated ? (
              <p className="mt-2 text-xs text-muted-foreground">
                Only the first 200 are shown. Narrow the question to see the rest.
              </p>
            ) : null}
          </div>
        ) : (
          <>
            <CommandEmpty>
              {canAsk
                ? "Nothing matches. Press Enter to ask it as a question instead."
                : "Nothing matches."}
            </CommandEmpty>

            {canAsk && looksLikeQuestion ? (
              <CommandGroup heading="Ask">
                <CommandItem value={`ask-${trimmed}`} onSelect={runAsk}>
                  <Sparkles className="mr-2 h-4 w-4" aria-hidden />
                  <span className="flex-1 truncate">Ask: “{trimmed}”</span>
                  {ask.isPending ? (
                    <span className="text-xs text-muted-foreground">Working…</span>
                  ) : (
                    <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[0.65rem]">
                      ↵
                    </kbd>
                  )}
                </CommandItem>
              </CommandGroup>
            ) : null}

            {tenancies.length > 0 ? (
              <CommandGroup heading="Tenancies">
                {tenancies.slice(0, 6).map((tenancy) => (
                  <CommandItem
                    key={tenancy.id}
                    value={`${tenancy.tenantName} ${tenancy.propertyName} ${tenancy.unitLabel}`}
                    onSelect={() => go("/app/tenancies/$tenancyId", { tenancyId: tenancy.id })}
                  >
                    <ClipboardList className="mr-2 h-4 w-4" aria-hidden />
                    <span className="flex-1 truncate">{tenancy.tenantName}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {tenancy.unitLabel}, {tenancy.propertyName}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}

            {properties.length > 0 ? (
              <CommandGroup heading="Properties">
                {properties.slice(0, 6).map((property) => (
                  <CommandItem
                    key={property.id}
                    value={`${property.name} ${property.city}`}
                    onSelect={() => go("/app/properties/$propertyId", { propertyId: property.id })}
                  >
                    <Building2 className="mr-2 h-4 w-4" aria-hidden />
                    <span className="flex-1 truncate">{property.name}</span>
                    <span className="truncate text-xs text-muted-foreground">{property.city}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}

            <CommandSeparator />

            <CommandGroup heading="Go to">
              {destinations.map((destination) => {
                const Icon = destination.icon;
                return (
                  <CommandItem
                    key={destination.to}
                    value={`${destination.label} ${destination.keywords}`}
                    onSelect={() => go(destination.to)}
                  >
                    <Icon className="mr-2 h-4 w-4" aria-hidden />
                    {destination.label}
                  </CommandItem>
                );
              })}
            </CommandGroup>

            {canAsk ? (
              <div className="border-t border-border px-3 py-2.5 text-xs text-muted-foreground">
                <Search className="mr-1.5 inline h-3 w-3" aria-hidden />
                Try “which tenancies expire in 90 days with rent above ₦3m” or “Lagos tenancies with
                money owed”.
              </div>
            ) : null}
          </>
        )}
      </CommandList>
    </CommandDialog>
  );
}

/** Cmd+K / Ctrl+K, in one place so no screen has to bind it. */
export function useCommandPalette(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen((current) => !current);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return [open, setOpen];
}
