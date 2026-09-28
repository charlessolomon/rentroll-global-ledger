import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { cn } from "@/lib/utils";

export type SortDirection = "asc" | "desc";

export interface SortState {
  key: string;
  direction: SortDirection;
}

export type SortAccessors<T> = Record<
  string,
  (row: T) => string | number | Date | null | undefined
>;

function compare(a: unknown, b: unknown): number {
  const aMissing = a === null || a === undefined || a === "";
  const bMissing = b === null || b === undefined || b === "";
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;

  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  if (typeof a === "number" && typeof b === "number") return a - b;

  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

export function useTableSort<T>(
  rows: readonly T[],
  accessors: SortAccessors<T>,
  initial?: SortState,
): {
  sorted: T[];
  sort: SortState | null;
  toggle: (key: string) => void;
} {
  const [sort, setSort] = useState<SortState | null>(initial ?? null);

  const toggle = useCallback((key: string) => {
    setSort((current) => {
      if (!current || current.key !== key) return { key, direction: "asc" };
      if (current.direction === "asc") return { key, direction: "desc" };
      return null;
    });
  }, []);

  const sorted = useMemo(() => {
    if (!sort) return [...rows];
    const accessor = accessors[sort.key];
    if (!accessor) return [...rows];

    const factor = sort.direction === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => compare(accessor(a), accessor(b)) * factor);
  }, [rows, sort, accessors]);

  return { sorted, sort, toggle };
}

export type Density = "comfortable" | "compact";

export function useTableDensity(storageKey: string): {
  density: Density;
  setDensity: (next: Density) => void;
  rowClass: string;
} {
  const [density, setDensityState] = useState<Density>("comfortable");

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(`rentroll.density.${storageKey}`);
      if (saved === "compact" || saved === "comfortable") setDensityState(saved);
    } catch {
      /* storage unavailable */
    }
  }, [storageKey]);

  const setDensity = useCallback(
    (next: Density) => {
      setDensityState(next);
      try {
        window.localStorage.setItem(`rentroll.density.${storageKey}`, next);
      } catch {
        /* storage unavailable */
      }
    },
    [storageKey],
  );

  const rowClass =
    density === "compact" ? "[&_td]:py-1.5 [&_th]:py-1.5 text-[13px]" : "[&_td]:py-3 [&_th]:py-2.5";

  return { density, setDensity, rowClass };
}

export function useRowNavigation<T>({
  rows,
  onOpen,
}: {
  rows: readonly T[];
  onOpen?: ((row: T, index: number) => void) | undefined;
}): {
  activeIndex: number;
  setActiveIndex: (index: number) => void;
  containerProps: {
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  };
  rowProps: (index: number) => {
    ref: (node: HTMLTableRowElement | null) => void;
    tabIndex: number;
    "aria-selected": boolean;
    "data-active": boolean | undefined;
    onFocus: () => void;
    onClick: () => void;
    className: string;
  };
} {
  const [activeIndex, setActiveIndex] = useState(-1);
  const nodes = useRef<Array<HTMLTableRowElement | null>>([]);

  useEffect(() => {
    if (activeIndex >= rows.length) setActiveIndex(rows.length - 1);
  }, [rows.length, activeIndex]);

  const focusRow = useCallback((index: number) => {
    setActiveIndex(index);
    nodes.current[index]?.focus();
  }, []);

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable='true']")) return;

      if (event.key === "ArrowDown") {
        event.preventDefault();
        focusRow(Math.min(activeIndex + 1, rows.length - 1));
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        focusRow(Math.max(activeIndex - 1, 0));
      } else if (event.key === "Home") {
        event.preventDefault();
        focusRow(0);
      } else if (event.key === "End") {
        event.preventDefault();
        focusRow(rows.length - 1);
      } else if (event.key === "Enter") {
        const row = rows[activeIndex];
        if (row !== undefined && onOpen) {
          event.preventDefault();
          onOpen(row, activeIndex);
        }
      } else if (event.key === "Escape") {
        nodes.current[activeIndex]?.blur();
        setActiveIndex(-1);
      }
    },
    [activeIndex, rows, focusRow, onOpen],
  );

  const rowProps = useCallback(
    (index: number) => ({
      ref: (node: HTMLTableRowElement | null) => {
        nodes.current[index] = node;
      },
      tabIndex: index === activeIndex || (activeIndex === -1 && index === 0) ? 0 : -1,
      "aria-selected": index === activeIndex,
      "data-active": index === activeIndex ? true : undefined,
      onFocus: () => setActiveIndex(index),
      onClick: () => setActiveIndex(index),
      className: cn(
        "cursor-pointer outline-none transition-colors",
        "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        index === activeIndex && "bg-muted/60",
      ),
    }),
    [activeIndex],
  );

  return { activeIndex, setActiveIndex, containerProps: { onKeyDown }, rowProps };
}
