import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useFxRates } from "@/lib/queries";
import { useSession } from "@/lib/session-context";
import { convert } from "@/lib/money";
import type { CurrencyCode, Money } from "@/types";

/**
 * The display-currency toggle.
 *
 * A portfolio holding ₦13,500,000 and $4,600 has TWO totals, not one. Native is
 * the default and the honest view. Choosing a currency converts for comparison,
 * and every converted figure keeps the original available — `converted()` is
 * what the money components use to mark it and put the billed amount in a title.
 *
 * THE RATE IS FETCHED, NEVER CONSTANT. This module previously imported a
 * hardcoded `FX.NGN_PER_USD` from the seed data, which meant every conversion in
 * the product was quoted at a number baked into the bundle at build time and
 * silently drifting from reality.
 *
 * When no rate has been captured for a pair, conversion is UNAVAILABLE: the
 * toggle reports `canConvert: false` and `view()` passes amounts through
 * untouched. Showing a figure at a guessed rate is worse than showing two.
 */

export type DisplayCurrency = "native" | CurrencyCode;

const STORAGE_KEY = "rentroll.display-currency";

interface DisplayCurrencyValue {
  display: DisplayCurrency;
  setDisplay: (next: DisplayCurrency) => void;
  /** NGN per USD, or null when no rate is on file. */
  rate: number | null;
  rateDate: string | null;
  /** False when no rate exists — the UI should not offer conversion. */
  canConvert: boolean;
  /** Native amounts pass straight through until a currency is chosen. */
  view: (value: Money | undefined | null) => Money | undefined | null;
  converted: (value: Money | undefined | null) => boolean;
}

const Ctx = createContext<DisplayCurrencyValue | null>(null);

export function DisplayCurrencyProvider({ children }: { children: ReactNode }) {
  const [display, setDisplayState] = useState<DisplayCurrency>("native");
  // Only ask for rates once there is somebody to ask on behalf of. This
  // provider wraps the public pages too, and the endpoint is authenticated.
  const { session, ready } = useSession();
  const { data } = useFxRates(ready && session !== null);

  useEffect(() => {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === "NGN" || raw === "USD" || raw === "native") setDisplayState(raw);
  }, []);

  const setDisplay = useCallback((next: DisplayCurrency) => {
    setDisplayState(next);
    if (typeof window !== "undefined") window.localStorage.setItem(STORAGE_KEY, next);
  }, []);

  const value = useMemo<DisplayCurrencyValue>(() => {
    // `convert` in money.ts takes NGN-per-USD and decides direction from the
    // source currency, so this is the one number the whole toggle needs.
    const usdToNgn = (data?.rates ?? []).find((r) => r.base === "USD" && r.quote === "NGN");
    const rate = usdToNgn ? Number(usdToNgn.rate) : null;
    const rateDate = usdToNgn?.asOf ?? null;
    const canConvert = rate !== null && Number.isFinite(rate) && rate > 0;

    const view = (money: Money | undefined | null) => {
      if (!money || display === "native" || money.currency === display) return money;
      // No rate on file: pass the native amount through rather than inventing
      // a conversion. The figure stays true, just not comparable.
      if (!canConvert || rate === null || rateDate === null) return money;
      return convert(money, display, rate, rateDate);
    };

    return {
      display,
      setDisplay,
      rate,
      rateDate,
      canConvert,
      view,
      converted: (money) =>
        Boolean(money && canConvert && display !== "native" && money.currency !== display),
    };
  }, [display, setDisplay, data]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDisplayCurrency() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useDisplayCurrency must be used inside DisplayCurrencyProvider");
  return ctx;
}
