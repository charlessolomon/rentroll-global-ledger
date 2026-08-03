import { cn } from "@/lib/utils";

/** Platform brand mark — Rentroll. Never used on customer-facing artifacts. */
export function RentrollMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={cn("h-7 w-7", className)}>
      <rect x="1.5" y="1.5" width="29" height="29" rx="8" fill="currentColor" opacity="0.12" />
      <path
        d="M9 23V9.6c0-.33.27-.6.6-.6h6.65a4.3 4.3 0 0 1 1.3 8.4L21.8 23h-3.6l-3.6-5.2H12V23H9Zm3-7.8h3.9a1.9 1.9 0 1 0 0-3.8H12v3.8Z"
        fill="currentColor"
      />
      <circle cx="23" cy="10.5" r="2.3" fill="currentColor" opacity="0.55" />
    </svg>
  );
}

export function RentrollWordmark({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-2", className)}>
      <RentrollMark />
      <span className="font-display text-[1.05rem] font-semibold tracking-tight">
        Rentroll
      </span>
    </span>
  );
}

/** Customer organisation brand — receipts, statements, portals, public forms. */
export function OrgBrand({
  name,
  logoUrl,
  subtitle,
  size = "md",
}: {
  name: string;
  logoUrl: string;
  subtitle?: string;
  size?: "sm" | "md" | "lg";
}) {
  const dims = size === "lg" ? "h-12 w-12" : size === "sm" ? "h-7 w-7" : "h-9 w-9";
  return (
    <div className="flex items-center gap-3">
      <img
        src={logoUrl}
        alt={`${name} logo`}
        className={cn(dims, "rounded-md object-cover hairline")}
        loading="lazy"
      />
      <div className="leading-tight">
        <div className={cn("font-display font-semibold", size === "lg" ? "text-lg" : "text-sm")}>
          {name}
        </div>
        {subtitle ? <div className="text-xs text-muted-foreground">{subtitle}</div> : null}
      </div>
    </div>
  );
}
