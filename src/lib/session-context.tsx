import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { Session as SupabaseSession } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { api, ApiError, type SessionMembership, type SessionPayload } from "@/lib/api-client";
import type { Session } from "@/lib/permissions";
import type { Membership, Permission, RoleKey } from "@/types";

/**
 * WHAT CHANGED, AND WHY IT MATTERS
 *
 * This used to read a userId out of localStorage and look the person up in
 * seed data. Anyone could edit that key and become an administrator of any
 * organisation. It was correct for a frontend-only prototype and is not
 * something that can survive contact with real data.
 *
 * Now: Supabase Auth holds the session, and membership, permissions and scope
 * come from the server on every load. The client still cannot be trusted — the
 * API re-checks every permission and RLS re-checks every row — but the values
 * here are at least no longer forgeable by the user they describe.
 *
 * The organisation SELECTION stays local, because it is a view preference. It
 * is validated against the memberships the server returned, so a tampered
 * value selects nothing rather than granting anything.
 */

const ORG_STORAGE_KEY = "rentroll.organisationId";

interface SessionContextValue {
  session: Session | null;
  /** False until both auth and the session fetch have settled. Guards must
   *  wait on this, or they redirect a signed-in person to the sign-in page. */
  ready: boolean;
  user: SessionPayload["user"] | undefined;
  organisation: OrganisationSummary | undefined;
  organisations: OrganisationSummary[];
  membership: SessionMembership | undefined;
  permissions: ReadonlySet<string>;
  error: string | null;
  signInWithPassword: (email: string, password: string) => Promise<void>;
  signInWithMagicLink: (email: string) => Promise<void>;
  signOut: () => Promise<void>;
  switchOrganisation: (organisationId: string) => void;
  refresh: () => Promise<void>;
}

/**
 * What the session bootstrap knows about an organisation.
 *
 * Deliberately not the whole Organisation record. This payload is fetched on
 * every page load and is the input to the organisation switcher, so it carries
 * identity and branding only.
 *
 * `licence` is absent on purpose: licences are a list with expiry dates that
 * drive admin warnings, and they belong to GET /v1/organisations/:id. It is
 * declared optional so screens that show it compile today and read `undefined`
 * until they are moved onto the detail endpoint.
 */
export interface OrganisationSummary {
  id: string;
  name: string;
  legalName: string;
  slug: string;
  logoUrl: string | null;
  brandColor: string;
  country: "NG" | "US";
  reportingCurrency: "NGN" | "USD";
  jurisdictions: string[];
  licence?: {
    body: string;
    registrationNumber: string;
    expiresOn: string;
  };
}

const SessionContext = createContext<SessionContextValue | null>(null);

function toOrganisation(membership: SessionMembership): OrganisationSummary {
  return {
    id: membership.organisationId,
    name: membership.organisationName,
    legalName: membership.organisationLegalName,
    slug: membership.organisationSlug,
    logoUrl: membership.organisationLogoUrl,
    brandColor: membership.organisationBrandColor,
    country: membership.organisationCountry,
    reportingCurrency: membership.reportingCurrency,
    jurisdictions: membership.jurisdictions,
  };
}

/**
 * Adapts the server's membership to the Membership shape the existing
 * permission helpers and components already expect, so this change does not
 * ripple through every route at once.
 *
 * scopePropertyIds keeps its null-means-unrestricted meaning deliberately: it
 * matches both src/lib/permissions.ts and the database, and collapsing null to
 * an empty array here would silently revoke every scoped user's access.
 */
function toMembership(membership: SessionMembership, userId: string): Membership {
  return {
    id: membership.membershipId,
    organisationId: membership.organisationId,
    userId,
    roleKey: membership.roleKey as RoleKey,
    scopePropertyIds: membership.scopePropertyIds,
    // Spread rather than `title: x ?? undefined`. Membership declares `title?:
    // string`, and under exactOptionalPropertyTypes an explicit undefined is
    // not the same as an absent key.
    ...(membership.title ? { title: membership.title } : {}),
    active: true,
  };
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [authSession, setAuthSession] = useState<SupabaseSession | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [payload, setPayload] = useState<SessionPayload | null>(null);
  const [payloadReady, setPayloadReady] = useState(false);
  const [organisationId, setOrganisationId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // ------------------------------------------------------------ auth

  useEffect(() => {
    let cancelled = false;

    void supabase.auth.getSession().then(({ data }) => {
      if (cancelled) return;
      setAuthSession(data.session);
      setAuthReady(true);
    });

    // Fires on sign-in, sign-out, token refresh and cross-tab changes, so a
    // session ended in one tab does not linger in another.
    const { data: subscription } = supabase.auth.onAuthStateChange((_event, next) => {
      setAuthSession(next);
      setAuthReady(true);
      if (!next) {
        setPayload(null);
        setPayloadReady(true);
      }
    });

    return () => {
      cancelled = true;
      subscription.subscription.unsubscribe();
    };
  }, []);

  // ------------------------------------------------------------ profile

  const load = useCallback(async () => {
    if (!authSession) {
      setPayload(null);
      setPayloadReady(true);
      return;
    }
    try {
      const next = await api.session();
      setPayload(next);
      setError(null);
    } catch (cause) {
      setPayload(null);
      // A verified token with no profile row means the account exists in auth
      // but was never provisioned into an organisation. Say so plainly rather
      // than looping on the sign-in screen.
      setError(
        cause instanceof ApiError && cause.code === "not_found"
          ? "This account is not set up in any organisation yet. Ask an administrator to invite you."
          : cause instanceof ApiError
            ? cause.message
            : "Could not load your account.",
      );
    } finally {
      setPayloadReady(true);
    }
  }, [authSession]);

  useEffect(() => {
    if (!authReady) return;
    setPayloadReady(false);
    void load();
  }, [authReady, load]);

  // ------------------------------------------------------------ organisation

  useEffect(() => {
    if (typeof window === "undefined") return;
    setOrganisationId(window.localStorage.getItem(ORG_STORAGE_KEY));
  }, []);

  const switchOrganisation = useCallback((next: string) => {
    setOrganisationId(next);
    if (typeof window !== "undefined") window.localStorage.setItem(ORG_STORAGE_KEY, next);
  }, []);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
    if (typeof window !== "undefined") window.localStorage.removeItem(ORG_STORAGE_KEY);
    setOrganisationId(null);
    setPayload(null);
  }, []);

  const signInWithPassword = useCallback(async (email: string, password: string) => {
    const { error: authError } = await supabase.auth.signInWithPassword({ email, password });
    if (authError) throw new Error(authError.message);
  }, []);

  const signInWithMagicLink = useCallback(async (email: string) => {
    const { error: authError } = await supabase.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: `${window.location.origin}/app` },
    });
    if (authError) throw new Error(authError.message);
  }, []);

  // ------------------------------------------------------------ value

  const value = useMemo<SessionContextValue>(() => {
    const memberships = payload?.memberships ?? [];

    // The stored id is validated against what the server returned. A tampered
    // value simply fails to match and selects nothing.
    const active = memberships.find((m) => m.organisationId === organisationId) ?? memberships[0];

    const session: Session | null =
      payload && active
        ? {
            userId: payload.user.id,
            organisationId: active.organisationId,
            membership: toMembership(active, payload.user.id),
          }
        : null;

    return {
      session,
      ready: authReady && payloadReady,
      user: payload?.user,
      organisation: active ? toOrganisation(active) : undefined,
      organisations: memberships.map(toOrganisation),
      membership: active,
      permissions: new Set(active?.permissions ?? []),
      error,
      signInWithPassword,
      signInWithMagicLink,
      signOut,
      switchOrganisation,
      refresh: load,
    };
  }, [
    payload,
    organisationId,
    authReady,
    payloadReady,
    error,
    signInWithPassword,
    signInWithMagicLink,
    signOut,
    switchOrganisation,
    load,
  ]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside SessionProvider");
  return ctx;
}

/**
 * Permission check for RENDERING only — whether to show a button, not whether
 * the action is allowed. The API and RLS decide that, and they are the only
 * answers that count.
 */
export function useCan(permission: Permission): boolean {
  const { permissions } = useSession();
  return permissions.has(permission);
}
