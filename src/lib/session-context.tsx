import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { getMembership, getOrganisation, getUser, listOrganisationsForUser } from "@/data";
import type { Session } from "@/lib/permissions";

const STORAGE_KEY = "rentroll.session";

interface SessionState {
  userId: string | null;
  organisationId: string | null;
}

interface SessionContextValue {
  session: Session | null;
  /** False until localStorage has been read, so guards don't redirect too early. */
  ready: boolean;
  user: ReturnType<typeof getUser>;
  organisation: ReturnType<typeof getOrganisation>;
  organisations: ReturnType<typeof listOrganisationsForUser>;
  signIn: (userId: string, organisationId?: string) => void;
  signOut: () => void;
  switchOrganisation: (organisationId: string) => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ userId: null, organisationId: null });
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      try {
        setState(JSON.parse(raw) as SessionState);
      } catch {
        /* ignore malformed state */
      }
    }
    setReady(true);
  }, []);

  const persist = useCallback((next: SessionState) => {
    setState(next);
    if (typeof window !== "undefined") {
      if (next.userId) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      else window.localStorage.removeItem(STORAGE_KEY);
    }
  }, []);

  const signIn = useCallback(
    (userId: string, organisationId?: string) => {
      const orgs = listOrganisationsForUser(userId);
      persist({ userId, organisationId: organisationId ?? orgs[0]?.id ?? null });
    },
    [persist],
  );

  const signOut = useCallback(() => persist({ userId: null, organisationId: null }), [persist]);

  const switchOrganisation = useCallback(
    (organisationId: string) => persist({ ...state, organisationId }),
    [persist, state],
  );

  const value = useMemo<SessionContextValue>(() => {
    const { userId, organisationId } = state;
    const membership = userId && organisationId ? getMembership(userId, organisationId) : undefined;
    const session: Session | null =
      userId && organisationId && membership ? { userId, organisationId, membership } : null;
    return {
      session,
      ready,
      user: userId ? getUser(userId) : undefined,
      organisation: organisationId ? getOrganisation(organisationId) : undefined,
      organisations: userId ? listOrganisationsForUser(userId) : [],
      signIn,
      signOut,
      switchOrganisation,
    };
  }, [state, ready, signIn, signOut, switchOrganisation]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside SessionProvider");
  return ctx;
}
