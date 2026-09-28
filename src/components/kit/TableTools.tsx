import { ArrowDown, ArrowUp, ChevronsUpDown, Rows2, Rows3 } from "lucide-react";
import { TableHead } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import type { Density, SortState } from "@/lib/table-tools";

export function SortableHead({
  sortKey,
  sort,
  onToggle,
  align = "left",
  className,
  children,
}: {
  sortKey: string;
  sort: SortState | null;
  onToggle: (key: string) => void;
  align?: "left" | "right";
  className?: string;
  children: React.ReactNode;
}) {
  const active = sort?.key === sortKey;
  const ariaSort = !active ? "none" : sort.direction === "asc" ? "ascending" : "descending";
  const Icon = !active ? ChevronsUpDown : sort.direction === "asc" ? ArrowUp : ArrowDown;

  return (
    <TableHead
      aria-sort={ariaSort}
      className={cn(align === "right" && "text-right", "p-0", className)}
    >
      <button
        type="button"
        onClick={() => onToggle(sortKey)}
        className={cn(
          "inline-flex w-full items-center gap-1.5 px-3 py-2 text-left font-medium",
          "rounded-sm transition-colors hover:text-foreground",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          align === "right" && "flex-row-reverse text-right",
          active ? "text-foreground" : "text-muted-foreground",
        )}
      >
        <span className="truncate">{children}</span>
        <Icon className={cn("h-3.5 w-3.5 shrink-0", !active && "opacity-40")} aria-hidden="true" />
      </button>
    </TableHead>
  );
}

export function DensityToggle({
  density,
  onChange,
}: {
  density: Density;
  onChange: (next: Density) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Row density"
      className="inline-flex items-center rounded-md border border-border bg-card p-0.5"
    >
      {(
        [
          ["comfortable", Rows2, "Comfortable"],
          ["compact", Rows3, "Compact"],
        ] as const
      ).map(([value, Icon, label]) => (
        <button
          key={value}
          type="button"
          onClick={() => onChange(value)}
          aria-pressed={density === value}
          title={label}
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded px-2 text-xs transition-colors",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            density === value
              ? "bg-muted font-medium text-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="sr-only sm:not-sr-only">{label}</span>
        </button>
      ))}
    </div>
  );
}
