import { Link, useRouterState } from "@tanstack/react-router";
import {
  Banknote,
  Calculator,
  Upload,
  Building2,
  ClipboardCheck,
  ClipboardList,
  FileText,
  Gauge,
  Hammer,
  Home,
  KeyRound,
  MessageSquare,
  Settings,
  ShieldCheck,
  Users,
  Wrench,
  Landmark,
} from "lucide-react";
import { RentrollWordmark } from "@/components/brand/Brand";
import { useSession } from "@/lib/session-context";
import { can } from "@/lib/permissions";
import { usePlatformStatus } from "@/lib/queries";
import type { Permission, RoleKey } from "@/types";
import { cn } from "@/lib/utils";

interface NavItem {
  to: string;
  label: string;
  icon: typeof Gauge;
  permission: Permission;
  hint?: string;
  /** When set, only these roles ever see the entry. */
  roles?: RoleKey[];
}

const PERSONAL: NavItem[] = [
  {
    to: "/app/portal",
    label: "My home",
    icon: Home,
    permission: "document.view",
    roles: ["tenant"],
  },
  {
    to: "/app/owner",
    label: "My properties",
    icon: KeyRound,
    permission: "property.view",
    roles: ["owner"],
  },
  {
    to: "/app/field",
    label: "My jobs",
    icon: Wrench,
    permission: "workorder.view",
    roles: ["field", "vendor"],
  },
];

const PRIMARY: NavItem[] = [
  { to: "/app", label: "Dashboard", icon: Gauge, permission: "property.view" },
  { to: "/app/properties", label: "Properties", icon: Building2, permission: "property.view" },
  {
    to: "/app/tenancies",
    label: "Lease Management",
    icon: ClipboardList,
    permission: "tenancy.view",
  },
  { to: "/app/money", label: "Payments", icon: Banknote, permission: "payment.view" },
  // Sits next to Money because they are two halves of one ledger: Money is what
  // tenants owe and paid, Accounting is what the agency spent and what that
  // leaves an owner.
  {
    to: "/app/accounting",
    label: "Bills & Statements",
    icon: Calculator,
    permission: "payment.view",
  },
  { to: "/app/sales", label: "Sales", icon: Landmark, permission: "sale.view" },
  {
    to: "/app/applications",
    label: "Applications",
    icon: FileText,
    permission: "application.view",
  },
  { to: "/app/maintenance", label: "Work Orders", icon: Hammer, permission: "workorder.view" },
  { to: "/app/messages", label: "Messages", icon: MessageSquare, permission: "message.view" },
  {
    to: "/app/inspections",
    label: "Move-in/out Inspections",
    icon: ClipboardCheck,
    permission: "inspection.record",
  },
  { to: "/app/people", label: "Contacts", icon: Users, permission: "property.view" },
  // Behind tenancy.create because that is what it ultimately does — bring
  // existing lettings in rather than key them one at a time.
  { to: "/app/import", label: "Import", icon: Upload, permission: "tenancy.create" },
];

const ADMIN: NavItem[] = [
  { to: "/app/admin", label: "Administration", icon: ShieldCheck, permission: "org.settings" },
  { to: "/app/settings", label: "Settings", icon: Settings, permission: "org.settings" },
];

export function AppSidebar({
  className,
  onNavigate,
}: {
  className?: string;
  onNavigate?: () => void;
}) {
  const { session, organisation } = useSession();
  const platform = usePlatformStatus();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const roleKey = session?.membership.roleKey;

  const visible = (items: NavItem[]) =>
    items.filter(
      (item) =>
        can(session, item.permission) &&
        (!item.roles || (roleKey ? item.roles.includes(roleKey) : false)),
    );

  const isActive = (to: string) => (to === "/app" ? pathname === "/app" : pathname.startsWith(to));

  const personal = visible(PERSONAL);

  return (
    <aside
      onClick={onNavigate}
      className={cn(
        "flex h-screen w-[248px] shrink-0 flex-col bg-sidebar text-sidebar-foreground",
        className,
      )}
    >
      <div className="flex h-16 items-center px-5 text-sidebar-foreground">
        <RentrollWordmark />
      </div>

      <nav className="flex-1 overflow-y-auto px-3 pb-4">
        {personal.length > 0 ? (
          <>
            <SectionLabel>Yours</SectionLabel>
            <ul className="space-y-0.5">
              {personal.map((item) => (
                <NavLink key={item.to} item={item} active={isActive(item.to)} />
              ))}
            </ul>
          </>
        ) : (
          <>
            <SectionLabel>Operations</SectionLabel>
            <ul className="space-y-0.5">
              {visible(PRIMARY).map((item) => (
                <NavLink key={item.to} item={item} active={isActive(item.to)} />
              ))}
            </ul>
          </>
        )}

        {platform.data?.platformAdmin ? (
          <>
            <SectionLabel className="mt-6">Platform</SectionLabel>
            <ul className="space-y-0.5">
              <NavLink
                item={{
                  to: "/app/platform",
                  label: "Organisations",
                  icon: Landmark,
                  permission: "property.view",
                }}
                active={isActive("/app/platform")}
              />
            </ul>
          </>
        ) : null}

        {visible(ADMIN).length > 0 && (
          <>
            <SectionLabel className="mt-6">Organisation</SectionLabel>
            <ul className="space-y-0.5">
              {visible(ADMIN).map((item) => (
                <NavLink key={item.to} item={item} active={isActive(item.to)} />
              ))}
            </ul>
          </>
        )}
      </nav>

      <div className="border-t border-sidebar-border px-5 py-4 text-xs text-sidebar-foreground/70">
        {organisation ? (
          <>
            <div className="font-medium text-sidebar-foreground/90">{organisation.name}</div>
            <div className="mt-0.5">{organisation.jurisdictions.join(" · ")}</div>
          </>
        ) : null}
        <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-sidebar-foreground/55">
          <Link to="/terms" className="hover:text-sidebar-foreground">
            Terms
          </Link>
          <Link to="/privacy" className="hover:text-sidebar-foreground">
            Privacy
          </Link>
        </div>
      </div>
    </aside>
  );
}

function SectionLabel({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "px-2 pb-2 pt-1 text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-sidebar-foreground/45",
        className,
      )}
    >
      {children}
    </div>
  );
}

function NavLink({ item, active }: { item: NavItem; active: boolean }) {
  const Icon = item.icon;
  return (
    <li>
      <Link
        to={item.to}
        className={cn(
          "focus-ringed group flex items-center gap-3 rounded-md px-2.5 py-2 text-sm transition-colors",
          active
            ? "bg-sidebar-accent text-sidebar-accent-foreground"
            : "text-sidebar-foreground/75 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
        )}
      >
        <Icon className={cn("h-4 w-4", active ? "text-sidebar-primary" : "opacity-70")} />
        <span className="font-medium">{item.label}</span>
      </Link>
    </li>
  );
}
