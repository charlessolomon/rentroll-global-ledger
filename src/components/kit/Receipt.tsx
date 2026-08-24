import { useState } from "react";
import { BadgeCheck, Check, Copy, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatDecimal } from "@/lib/money";
import { formatDate } from "@/lib/portfolio";
import { cn } from "@/lib/utils";

/**
 * THE RECEIPT.
 *
 * The one artifact a tenant keeps. It gets forwarded to a spouse on WhatsApp,
 * shown to a landlord, and produced two years later in a dispute — so it has to
 * stand alone, with no app around it to explain what it is.
 *
 * Three things follow from that:
 *
 *   THE AGENT'S IDENTITY AT THE TOP, not ours. A tenant paid Ashgrove Estates.
 *   The legal name sits under the trading name because that is what a dispute
 *   turns on, and the licence badge is there because in Lagos it is the thing
 *   that distinguishes a real agent from someone collecting rent.
 *
 *   ITEMISED, ALWAYS. "₦5,175,000 received" tells a tenant nothing they can use.
 *   The breakdown — rent for which year, agency fee, legal fee, refundable
 *   caution deposit — is what turns a number into a record. Refundable lines are
 *   marked, because a deposit is the tenant's money being held, not spent.
 *
 *   THE REFERENCE IN MONOSPACE. It gets read down a phone line and typed into a
 *   bank app. Proportional digits are where transcription errors come from.
 *
 * A VOIDED PAYMENT STILL RENDERS, struck through and clearly marked. Someone
 * holding a forwarded copy must be able to tell it no longer stands; silently
 * refusing to show it would leave them with a screenshot they still believe.
 */

export interface ReceiptItem {
  label: string;
  kind: string;
  amount: string;
  periodStart: string | null;
  periodEnd: string | null;
  refundable: boolean;
}

export interface ReceiptData {
  receipt: {
    paymentId: string;
    reference: string;
    amount: { amount: string; currency: "NGN" | "USD" };
    receivedOn: string;
    method: string;
    note: string | null;
    voided: boolean;
    voidReason: string | null;
    items: ReceiptItem[];
    recordedByName: string | null;
  };
  tenant: { name: string; email: string | null };
  property: {
    name: string;
    addressLine: string;
    city: string;
    unitLabel: string;
    jurisdictionCode: string;
  };
  organisation: {
    name: string;
    legalName: string;
    logoUrl: string | null;
    brandColor: string;
    supportEmail: string | null;
    supportPhone: string | null;
    licence: { body: string; registrationNumber: string } | null;
  };
}

const METHOD_LABEL: Record<string, string> = {
  card: "Card",
  transfer: "Bank transfer",
  cash: "Cash",
  ussd: "USSD",
  pos: "POS",
  ach: "ACH",
};

export function Receipt({ data, className }: { data: ReceiptData; className?: string }) {
  const { receipt, tenant, property, organisation } = data;
  const [copied, setCopied] = useState(false);
  const [shared, setShared] = useState<string | null>(null);

  const currency = receipt.amount.currency;
  const dateFormat = property.jurisdictionCode.startsWith("US") ? "MM/dd/yyyy" : "dd/MM/yyyy";

  /**
   * The plain-text form, for WhatsApp.
   *
   * Written to be readable as a message rather than as a dump of the card above:
   * a tenant forwarding this wants something a person reads, so the total and
   * the reference lead and the breakdown follows.
   */
  function asText(): string {
    const lines = [
      `${organisation.name} — payment receipt`,
      ``,
      `${formatDecimal(receipt.amount.amount, currency)} received on ${formatDate(receipt.receivedOn, dateFormat)}`,
      `Reference: ${receipt.reference}`,
      ``,
      `${property.name}, ${property.unitLabel}`,
      `Tenant: ${tenant.name}`,
      ``,
    ];

    if (receipt.items.length > 0) {
      lines.push(`What this covered:`);
      for (const item of receipt.items) {
        lines.push(
          `  • ${item.label} — ${formatDecimal(item.amount, currency)}` +
            (item.refundable ? " (refundable)" : ""),
        );
      }
      lines.push(``);
    }

    if (receipt.voided) {
      lines.push(`⚠️ THIS RECEIPT HAS BEEN VOIDED and no longer stands.`);
      lines.push(``);
    }

    if (organisation.supportPhone) lines.push(`Questions: ${organisation.supportPhone}`);
    return lines.join("\n");
  }

  async function share() {
    const text = asText();
    // The Web Share API opens the OS sheet, which on a phone includes WhatsApp
    // directly. Clipboard is the fallback on desktop, where there is no sheet.
    if (typeof navigator !== "undefined" && navigator.share) {
      try {
        await navigator.share({ title: `Receipt ${receipt.reference}`, text });
        setShared("Shared");
        return;
      } catch {
        // The user dismissed the sheet, or the browser refused. Fall through to
        // the clipboard rather than reporting a failure they caused.
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      setShared("Copied — paste it into WhatsApp");
    } catch {
      setShared("Could not copy. Select the receipt and copy it manually.");
    }
  }

  async function copyReference() {
    try {
      await navigator.clipboard.writeText(receipt.reference);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable — the reference is selectable on screen */
    }
  }

  return (
    <div className={cn("space-y-3", className)}>
      <article
        className={cn(
          "overflow-hidden rounded-2xl border border-border bg-card shadow-lift",
          receipt.voided && "opacity-90",
        )}
        // print-friendly: a tenant may just hit print
        style={{ colorScheme: "light" }}
      >
        {/* The agent's identity. */}
        <header
          className="flex items-start gap-3 px-6 py-5 text-white"
          style={{ backgroundColor: organisation.brandColor }}
        >
          {organisation.logoUrl ? (
            <img
              src={organisation.logoUrl}
              alt=""
              className="h-10 w-10 shrink-0 rounded bg-white/10 object-contain"
            />
          ) : null}
          <div className="min-w-0 flex-1">
            <div className="font-display text-lg font-semibold leading-tight">
              {organisation.name}
            </div>
            {organisation.legalName !== organisation.name ? (
              <div className="text-xs opacity-80">{organisation.legalName}</div>
            ) : null}
          </div>
          {organisation.licence ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white/20 px-2 py-0.5 text-[0.68rem]">
              <BadgeCheck className="h-3 w-3" aria-hidden /> {organisation.licence.body}
            </span>
          ) : null}
        </header>

        {receipt.voided ? (
          <p role="alert" className="bg-overdue px-6 py-2.5 text-sm font-semibold text-white">
            This receipt has been voided and no longer stands.
            {receipt.voidReason ? ` ${receipt.voidReason}` : ""}
          </p>
        ) : null}

        <div className="px-6 py-5">
          {/* The figure, set large — this is what the tenant looks for. */}
          <div className="text-[0.68rem] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
            Payment received
          </div>
          <div
            className={cn(
              "tabular mt-1 font-display text-4xl font-semibold",
              receipt.voided && "line-through decoration-2",
            )}
          >
            {formatDecimal(receipt.amount.amount, currency)}
          </div>
          <div className="mt-1 text-sm text-muted-foreground">
            {formatDate(receipt.receivedOn, dateFormat)} ·{" "}
            {METHOD_LABEL[receipt.method] ?? receipt.method}
          </div>

          {/* The reference, monospace and copyable. */}
          <button
            type="button"
            onClick={() => void copyReference()}
            className="focus-ringed mt-4 flex w-full items-center justify-between gap-3 rounded-lg border border-border bg-elevated px-3 py-2.5 text-left"
          >
            <span>
              <span className="block text-[0.68rem] uppercase tracking-[0.14em] text-muted-foreground">
                Reference
              </span>
              <span className="font-mono text-sm font-medium">{receipt.reference}</span>
            </span>
            {copied ? (
              <Check className="h-4 w-4 shrink-0 text-paid" aria-hidden />
            ) : (
              <Copy className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            )}
            <span className="sr-only">Copy the reference</span>
          </button>

          {/* What it covered. */}
          <div className="mt-5">
            <div className="text-[0.68rem] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
              What this covered
            </div>
            {receipt.items.length === 0 ? (
              <p className="mt-2 text-sm text-muted-foreground">
                This payment has not yet been applied to any charge. Your agent will allocate it,
                and this receipt will then show the breakdown.
              </p>
            ) : (
              <ul className="mt-2 divide-y divide-border">
                {receipt.items.map((item, index) => (
                  <li key={index} className="flex items-baseline justify-between gap-3 py-2">
                    <span className="min-w-0">
                      <span className="block text-sm">{item.label}</span>
                      {item.refundable ? (
                        <span className="text-xs text-muted-foreground">
                          Refundable — held, not spent
                        </span>
                      ) : null}
                    </span>
                    <span className="tabular shrink-0 text-sm font-medium">
                      {formatDecimal(item.amount, currency)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Who and where. */}
          <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-border pt-4 text-sm">
            <div>
              <dt className="text-xs text-muted-foreground">Tenant</dt>
              <dd className="mt-0.5 font-medium">{tenant.name}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Property</dt>
              <dd className="mt-0.5 font-medium">
                {property.name}
                <span className="block text-xs font-normal text-muted-foreground">
                  {property.unitLabel} · {property.city}
                </span>
              </dd>
            </div>
          </dl>

          {receipt.note ? (
            <p className="mt-4 rounded-md bg-muted px-3 py-2 text-sm">{receipt.note}</p>
          ) : null}
        </div>

        <footer className="border-t border-border bg-elevated px-6 py-3 text-xs text-muted-foreground">
          {organisation.supportPhone || organisation.supportEmail ? (
            <span>
              Questions?{" "}
              {organisation.supportPhone ? (
                <a href={`tel:${organisation.supportPhone}`} className="underline">
                  {organisation.supportPhone}
                </a>
              ) : null}
              {organisation.supportPhone && organisation.supportEmail ? " · " : ""}
              {organisation.supportEmail ? (
                <a href={`mailto:${organisation.supportEmail}`} className="underline">
                  {organisation.supportEmail}
                </a>
              ) : null}
            </span>
          ) : (
            <span>{organisation.legalName}</span>
          )}
          {organisation.licence ? (
            <span className="mt-1 block font-mono">
              {organisation.licence.body} {organisation.licence.registrationNumber}
            </span>
          ) : null}
        </footer>
      </article>

      <div className="flex gap-2">
        <Button className="h-11 flex-1" onClick={() => void share()}>
          <Share2 className="mr-1.5 h-4 w-4" /> Share
        </Button>
        <Button variant="outline" className="h-11" onClick={() => window.print()}>
          Print
        </Button>
      </div>

      {shared ? (
        <p role="status" className="text-center text-xs text-muted-foreground">
          {shared}
        </p>
      ) : null}
    </div>
  );
}
