import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Check, Copy, QrCode } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * THE SHAREABLE APPLICATION LINK.
 *
 * The spec asks for "a unique shareable application link per property with copy
 * button and QR code". What existed was the slug printed as truncated grey
 * text — `/apply/adeniyi-jones` — with no copy control, no QR and, worse, no
 * origin. An agent could read it and could not use it: the one thing they
 * actually do with this link is paste it into WhatsApp, and a path fragment
 * pasted into WhatsApp is not a link.
 *
 * So this component exists to make the link LEAVE the app. The full absolute
 * URL, one tap to copy it, and a QR for the cases the copy button cannot serve
 * — a printed board outside the building, a flyer, a phone held up at a viewing.
 */
export function ApplicationLink({ slug, open }: { slug: string; open: boolean }) {
  // Built from the browser's own origin rather than a configured base URL, so
  // the link is correct on localhost, on a preview deploy and in production
  // without anything to keep in step.
  const url =
    typeof window === "undefined" ? `/apply/${slug}` : `${window.location.origin}/apply/${slug}`;

  const [copied, setCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [qr, setQr] = useState<string | null>(null);

  useEffect(() => {
    if (!showQr) return;
    let live = true;

    QRCode.toDataURL(url, {
      width: 320,
      margin: 1,
      // Q, not the default M. This code gets printed and photographed in poor
      // light on a wall outside a Lagos walk-up; the extra redundancy is what
      // makes a scuffed or partly shaded print still scan.
      errorCorrectionLevel: "Q",
      color: { dark: "#0f2e2b", light: "#ffffff" },
    })
      .then((data) => live && setQr(data))
      .catch(() => live && setQr(null));

    return () => {
      live = false;
    };
  }, [showQr, url]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard is blocked outside a secure context and in some embedded
      // webviews. The URL is selectable on screen, so the agent is not stuck —
      // but pretending the copy worked would be worse than doing nothing.
      setCopied(false);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md border border-border bg-muted/40 px-2.5 py-1.5 font-mono text-xs">
          {url}
        </code>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={copy}
          // The label changes, so a screen reader hears the result rather than
          // only seeing the tick.
          aria-label={copied ? "Application link copied" : "Copy application link"}
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-[--color-status-paid]" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
          <span className="ml-1.5">{copied ? "Copied" : "Copy"}</span>
        </Button>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setShowQr((v) => !v)}
          aria-expanded={showQr}
          aria-label={showQr ? "Hide QR code" : "Show QR code"}
        >
          <QrCode className="h-3.5 w-3.5" />
        </Button>
      </div>

      {/* Applications being closed does not remove the link — it changes what
          happens to anyone who follows it, and an agent about to print a QR
          needs to know that before the flyers come back. */}
      {!open ? (
        <p className="text-xs text-muted-foreground">
          This property is not accepting applications, so anyone following this link is turned away.
          Reopen applications before sharing it.
        </p>
      ) : null}

      {showQr ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-border bg-card p-4">
          {qr ? (
            <>
              <img
                src={qr}
                alt={`QR code linking to the application form for ${slug}`}
                width={200}
                height={200}
              />
              <a
                href={qr}
                download={`application-${slug}.png`}
                className="text-xs text-muted-foreground underline underline-offset-4"
              >
                Download for printing
              </a>
            </>
          ) : (
            <div className="h-[200px] w-[200px] animate-pulse rounded bg-muted" />
          )}
        </div>
      ) : null}
    </div>
  );
}
