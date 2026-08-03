import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { Charge, Tenancy, Unit } from "@/types";

type Tone = "neutral" | "paid" | "due" | "overdue" | "info" | "muted";

const TONES: Record<Tone, string> = {
  neutral: "bg-secondary text-secondary-foreground",
  paid: "bg-paid-soft text-paid",
  due: "bg-due-soft text-due",
  overdue: "bg-overdue-soft text-overdue",
  info: "bg-accent text-accent-foreground",
  muted: "bg-muted text-muted-foreground",
};

export function Pill({
  children,
  tone = "neutral",
  className,
}: {
  children: ReactNode;
  tone?: Tone;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.7rem] font-medium tracking-[0.01em]",
        TONES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

const UNIT_STATUS: Record<Unit["status"], { label: string; tone: Tone }> = {
  occupied: { label: "Occupied", tone: "paid" },
  vacant: { label: "Vacant", tone: "due" },
  notice: { label: "On notice", tone: "info" },
  offline: { label: "Offline", tone: "muted" },
};

export function UnitStatusPill({ status }: { status: Unit["status"] }) {
  const meta = UNIT_STATUS[status];
  return <Pill tone={meta.tone}>{meta.label}</Pill>;
}

const TENANCY_STATUS: Record<Tenancy["status"], { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "muted" },
  pending_signature: { label: "Awaiting signature", tone: "due" },
  active: { label: "Active", tone: "paid" },
  expiring: { label: "Expiring", tone: "due" },
  ended: { label: "Ended", tone: "muted" },
};

export function TenancyStatusPill({ status }: { status: Tenancy["status"] }) {
  const meta = TENANCY_STATUS[status];
  return <Pill tone={meta.tone}>{meta.label}</Pill>;
}

const CHARGE_STATUS: Record<Charge["status"], { label: string; tone: Tone }> = {
  due: { label: "Due", tone: "due" },
  part_paid: { label: "Part paid", tone: "due" },
  paid: { label: "Paid", tone: "paid" },
  overdue: { label: "Overdue", tone: "overdue" },
};

export function ChargeStatusPill({ status }: { status: Charge["status"] }) {
  const meta = CHARGE_STATUS[status];
  return <Pill tone={meta.tone}>{meta.label}</Pill>;
}
