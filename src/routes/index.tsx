import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { ArrowRight, Building2, Globe2, ShieldCheck } from "lucide-react";
import { RentrollWordmark } from "@/components/brand/Brand";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { listUsers, listMembershipsForUser, getOrganisation } from "@/data";
import { ROLES } from "@/lib/permissions";
import { useSession } from "@/lib/session-context";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Sign in | Rentroll" },
      {
        name: "description",
        content:
          "Rentroll is property management software for cross-border owners and the agencies that manage for them, across Nigeria and the United States.",
      },
      { property: "og:title", content: "Sign in | Rentroll" },
      {
        property: "og:description",
        content: "Manage Nigerian and US property in one ledger: rent cycles, fees, compliance and owner statements.",
      },
    ],
  }),
  component: SignIn,
});

function SignIn() {
  const { session, ready, signIn } = useSession();
  const navigate = useNavigate();

  useEffect(() => {
    if (ready && session) void navigate({ to: "/app" });
  }, [ready, session, navigate]);

  const demo = listUsers()
    .flatMap((user) => listMembershipsForUser(user.id).slice(0, 1).map((m) => ({ user, membership: m })))
    .slice(0, 5);

  return (
    <div className="grid min-h-screen lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <section className="flex flex-col justify-between px-5 py-8 sm:px-8 sm:py-10 lg:px-16">
        <RentrollWordmark />

        <div className="mx-auto w-full max-w-sm py-12">
          <h1 className="text-3xl font-semibold leading-tight">Welcome back</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Sign in to your organisation's back office.
          </p>

          <form
            className="mt-8 space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              const first = demo[0];
              if (first) signIn(first.user.id, first.membership.organisationId);
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="email">Work email</Label>
              <Input id="email" type="email" placeholder="you@agency.com" autoComplete="email" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="password">Password</Label>
              <Input id="password" type="password" placeholder="••••••••" autoComplete="current-password" />
            </div>
            <Button type="submit" className="h-11 w-full">
              Sign in <ArrowRight className="ml-1 h-4 w-4" />
            </Button>
          </form>

          <div className="my-8 flex items-center gap-3">
            <Separator className="flex-1" />
            <span className="text-[0.7rem] uppercase tracking-[0.14em] text-muted-foreground">
              Demo accounts
            </span>
            <Separator className="flex-1" />
          </div>

          <ul className="space-y-2">
            {demo.map(({ user, membership }) => (
              <li key={membership.id}>
                <button
                  type="button"
                  onClick={() => signIn(user.id, membership.organisationId)}
                  className="focus-ringed flex w-full items-center gap-3 rounded-lg border border-border bg-elevated px-3 py-2.5 text-left transition-shadow hover:shadow-plate"
                >
                  <img src={user.avatarUrl} alt="" className="h-9 w-9 rounded-full object-cover" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{user.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {ROLES[membership.roleKey].label} · {getOrganisation(membership.organisationId)?.name}
                    </span>
                  </span>
                  <ArrowRight className="h-4 w-4 text-muted-foreground" />
                </button>
              </li>
            ))}
          </ul>
        </div>

        <div className="space-y-2 text-xs text-muted-foreground">
          <p>Rentroll is the ledger, never the wallet. Funds settle directly to your own processor.</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <Link to="/terms" className="hover:text-foreground">
              Terms of use
            </Link>
            <Link to="/privacy" className="hover:text-foreground">
              Privacy policy
            </Link>
          </div>
        </div>

      </section>

      <section className="relative hidden overflow-hidden bg-sidebar lg:block">
        <img
          src="https://picsum.photos/seed/rentroll-signin/1200/1600"
          alt="Residential property at dusk"
          className="absolute inset-0 h-full w-full object-cover opacity-45"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-sidebar via-sidebar/70 to-sidebar/25" />
        <div className="relative flex h-full flex-col justify-end gap-8 p-14 text-sidebar-foreground">
          <blockquote className="max-w-md font-display text-2xl leading-snug">
            One ledger for a flat in Ikeja and a condo in Houston, with the fee stack, the
            compliance clock and the exchange rate all in the right place.
          </blockquote>
          <ul className="grid gap-4 text-sm text-sidebar-foreground/80">
            <Feature icon={Globe2} title="Two markets, one codebase">
              Nigerian annual rent in naira, US monthly rent in dollars.
            </Feature>
            <Feature icon={Building2} title="Owners across borders">
              Headline figures in the owner's reporting currency, rate and date shown.
            </Feature>
            <Feature icon={ShieldCheck} title="Compliance as protection">
              Stamp duty, LASRERA registration, deposit clocks and adverse action.
            </Feature>
          </ul>
        </div>
      </section>
    </div>
  );
}

function Feature({
  icon: Icon,
  title,
  children,
}: {
  icon: typeof Globe2;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <li className="flex gap-3">
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-sidebar-primary" />
      <span>
        <span className="block font-medium text-sidebar-foreground">{title}</span>
        {children}
      </span>
    </li>
  );
}
