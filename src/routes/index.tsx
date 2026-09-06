import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import {
  ArrowRight,
  Building2,
  Eye,
  EyeOff,
  Globe2,
  Loader2,
  MailCheck,
  ShieldCheck,
} from "lucide-react";
import { RentrollWordmark } from "@/components/brand/Brand";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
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
        content:
          "Manage Nigerian and US property in one ledger: rent cycles, fees, compliance and owner statements.",
      },
    ],
  }),
  component: SignIn,
});

function SignIn() {
  const {
    session,
    ready,
    error: sessionError,
    signInWithPassword,
    signInWithMagicLink,
  } = useSession();
  const navigate = useNavigate();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"password" | "link" | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [linkSent, setLinkSent] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => {
    if (ready && session) void navigate({ to: "/app" });
  }, [ready, session, navigate]);

  // A signed-in person whose account belongs to no organisation lands back
  // here. Surfacing the reason beats an unexplained redirect loop.
  const message = formError ?? sessionError;

  async function submitPassword(event: React.FormEvent) {
    event.preventDefault();
    setFormError(null);
    setBusy("password");
    try {
      await signInWithPassword(email.trim(), password);
    } catch (cause) {
      // Never distinguish "no such account" from "wrong password": that turns
      // the form into an oracle for which email addresses are registered.
      setFormError(
        cause instanceof Error && /invalid/i.test(cause.message)
          ? "That email and password do not match."
          : cause instanceof Error
            ? cause.message
            : "Could not sign in.",
      );
    } finally {
      setBusy(null);
    }
  }

  async function submitMagicLink() {
    if (!email.trim()) {
      setFormError("Enter your work email first.");
      return;
    }
    setFormError(null);
    setBusy("link");
    try {
      await signInWithMagicLink(email.trim());
      setLinkSent(true);
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : "Could not send the link.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <section className="flex flex-col justify-between px-5 py-8 sm:px-8 sm:py-10 lg:px-16">
        <RentrollWordmark />

        <div className="mx-auto w-full max-w-sm py-12">
          <h1 className="text-3xl font-semibold leading-tight">Welcome back</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Sign in to your organisation's back office.
          </p>

          {linkSent ? (
            <div className="mt-8 rounded-lg border border-border bg-elevated p-4">
              <MailCheck className="h-5 w-5 text-sidebar-primary" />
              <p className="mt-3 text-sm font-medium">Check your email</p>
              <p className="mt-1 text-sm text-muted-foreground">
                We sent a sign-in link to {email}. It expires in an hour.
              </p>
              <Button
                type="button"
                variant="ghost"
                className="mt-3 h-9 px-0 text-sm"
                onClick={() => setLinkSent(false)}
              >
                Use a password instead
              </Button>
            </div>
          ) : (
            <>
              <form className="mt-8 space-y-4" onSubmit={submitPassword}>
                <div className="space-y-1.5">
                  <Label htmlFor="email">Work email</Label>
                  <Input
                    id="email"
                    type="email"
                    required
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="you@agency.com"
                    autoComplete="email"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="password">Password</Label>
                  {/* The reveal control sits INSIDE the field's box, so the
                      input keeps its full width and the layout does not shift
                      when it toggles. pr-11 reserves the space it occupies. */}
                  <div className="relative">
                    <Input
                      id="password"
                      type={showPassword ? "text" : "password"}
                      required
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      placeholder="••••••••"
                      autoComplete="current-password"
                      className="pr-11"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((shown) => !shown)}
                      // type="button" is load-bearing: a bare <button> inside a
                      // form defaults to submit, so tapping the eye would try
                      // to sign in with whatever had been typed so far.
                      // w-11 alongside the input's h-9 gives a 44px-wide target,
                      // which is the size that matters on a phone — where
                      // mistyping a long password is most likely in the first
                      // place.
                      className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      // The label names what the control DOES, not what the
                      // field currently is, so a screen reader announces the
                      // action on offer rather than the present state.
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      aria-pressed={showPassword}
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {message ? (
                  <p role="alert" className="text-sm text-destructive">
                    {message}
                  </p>
                ) : null}

                <Button type="submit" className="h-11 w-full" disabled={busy !== null}>
                  {busy === "password" ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null}
                  Sign in <ArrowRight className="ml-1 h-4 w-4" />
                </Button>
              </form>

              <div className="my-8 flex items-center gap-3">
                <Separator className="flex-1" />
                <span className="text-[0.7rem] uppercase tracking-[0.14em] text-muted-foreground">
                  or
                </span>
                <Separator className="flex-1" />
              </div>

              {/* Email link sign-in matters for tenants and caretakers, who are
                  often on a shared or low-end device where a remembered
                  password is the wrong assumption. */}
              <Button
                type="button"
                variant="outline"
                className="h-11 w-full"
                onClick={() => void submitMagicLink()}
                disabled={busy !== null}
              >
                {busy === "link" ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null}
                Email me a sign-in link
              </Button>
            </>
          )}
        </div>

        <div className="space-y-2 text-xs text-muted-foreground">
          <p>
            Rentroll is the ledger, never the wallet. Funds settle directly to your own processor.
          </p>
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
