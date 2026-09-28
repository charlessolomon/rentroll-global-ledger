import { useState } from "react";
import { Copy, Inbox, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Pill } from "@/components/kit/Pill";
import { apiBaseUrl } from "@/lib/api-client";
import { describeApiError } from "@/lib/form-errors";
import { useInboundEmailSettings, useRotateInboundEmail } from "@/lib/queries";

export function InboundEmailPanel() {
  const { data, isLoading } = useInboundEmailSettings();
  const rotate = useRotateInboundEmail();
  const [webhookUrl, setWebhookUrl] = useState<string | null>(null);

  async function generate() {
    if (
      data?.configured &&
      !window.confirm(
        "Generating a new address stops the old one working immediately. Update your email forwarding afterwards. Continue?",
      )
    ) {
      return;
    }
    try {
      const result = await rotate.mutateAsync();
      setWebhookUrl(`${apiBaseUrl}${result.webhookPath}`);
    } catch (cause) {
      toast.error("Could not generate the address", { description: describeApiError(cause) });
    }
  }

  return (
    <section className="max-w-2xl rounded-xl border border-border bg-card p-5 shadow-plate">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Inbox className="h-4 w-4 text-muted-foreground" aria-hidden />
          <h2 className="font-display text-base font-semibold">Application inbox</h2>
        </div>
        {isLoading ? null : data?.configured ? (
          <Pill tone="paid">Connected</Pill>
        ) : (
          <Pill tone="muted">Not set up</Pill>
        )}
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        Emails sent to your applications address appear under Applications, ready to turn into an
        application. Your email provider&apos;s inbound routing posts each email to the address
        below.
      </p>

      {webhookUrl ? (
        <div className="mt-4 space-y-2">
          <p className="text-sm font-medium">
            Copy this now. For security it is shown once and cannot be retrieved later.
          </p>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-md border border-border bg-muted px-3 py-2 text-xs">
              {webhookUrl}
            </code>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void navigator.clipboard
                  .writeText(webhookUrl)
                  .then(() => toast.success("Copied."))
                  .catch(() => toast.error("Copy failed. Select the address and copy it by hand."))
              }
            >
              <Copy className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Copy
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Expected body: JSON with from, subject, text, optional messageId and attachments
            (filename, contentType, contentBase64). PDF and image attachments up to 5 MB are kept.
          </p>
        </div>
      ) : null}

      <Button
        className="mt-4"
        variant={data?.configured ? "outline" : "default"}
        onClick={() => void generate()}
        disabled={rotate.isPending}
      >
        <RefreshCw className="mr-1.5 h-4 w-4" aria-hidden />
        {data?.configured ? "Generate a new address" : "Set up the application inbox"}
      </Button>
    </section>
  );
}
