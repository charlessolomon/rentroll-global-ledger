import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { FX } from "@/data/jurisdictions";
import { convert } from "@/lib/money";
import type { CurrencyCode, Money } from "@/types";

export type DisplayCurrency = "native" | CurrencyCode;

const STORAGE_KEY = "rentroll.display-currency";

interface DisplayCurrencyValue {
  display: DisplayCurrency;
  setDisplay: (next: DisplayCurrency) => void;
  rate: number;
  rateDate: string;
  /** Native amounts pass straight through until a currency button is clicked. */
  view: (value: Money | undefined | null) => Money | undefined | null;
  converted: (value: Money | undefined | null) => boolean;
}

const Ctx = createContext<DisplayCurrencyValue | null>(null);

export function DisplayCurrencyProvider({ children }: { children: ReactNode }) {
  const [display, setDisplayState] = useState<DisplayCurrency>("native");

  useEffect(() => {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === "NGN" || raw === "USD" || raw === "native") setDisplayState(raw);
  }, []);

  const setDisplay = useCallback((next: DisplayCurrency) => {
    setDisplayState(next);
    if (typeof window !== "undefined") window.localStorage.setItem(STORAGE_KEY, next);
  }, []);

  const value = useMemo<DisplayCurrencyValue>(() => {
    const view = (money: Money | undefined | null) => {
      if (!money || display === "native" || money.currency === display) return money;
      return convert(money, display, FX.NGN_PER_USD, FX.date);
    };
    return {
      display,
      setDisplay,
      rate: FX.NGN_PER_USD,
      rateDate: FX.date,
      view,
      converted: (money) => Boolean(money && display !== "native" && money.currency !== display),
    };
  }, [display, setDisplay]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDisplayCurrency() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useDisplayCurrency must be used inside DisplayCurrencyProvider");
  return ctx;
}
