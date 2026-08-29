import { useState } from "react";
import { CreditCard, Loader2, ShieldCheck, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { QueryState } from "@/components/kit/QueryState";
import { usePaymentGateways, useConnectPaymentGateway } from "@/lib/queries";

/**
 * CONNECTING AN AGENCY'S OWN PAYMENT ACCOUNT.
 *
 * The money never touches this platform. Each agency connects their own Stripe
 * or Paystack account and rent settles directly to them, which is what keeps
 * this out of money transmission — a licensing regime in the USA, not a
 * paperwork detail. The screen says so, because an agency handing over an API
 * key is entitled to know where their rent is going to land.
 *
 * A KEY IS WRITE-ONLY once entered. There is no endpoint that returns one and
 * no field here that shows one: an admin who has lost theirs re-issues it from
 * the provider's dashboard, which is where it belongs. The last four characters
 * are kept so two connected accounts can be told apart, and that is all.
 */

const PROVIDERS = [
  {
    key: "stripe" as const,
    name: "Stripe",
    currency: "USD",
    market: "United States",
    keyHint: "sk_live_… or a restricted key",
    /** Stripe issues a separate signing secret; Paystack signs with the API key. */
    needsWebhookSecret: true,
    webhookHint: "whsec_…",
  },
  {
    key: "paystack" as const,
    name: "Paystack",
    currency: "NGN",
    market: "Nigeria",
    keyHint: "sk_live_…",
    needsWebhookSecret: false,
    webhookHint: "",
  },
];

export function PaymentGatewayPanel() {
  const query = usePaymentGateways();
  const connected = query.data?.gateways ?? [];
  const encryptionConfigured = query.data?.encryptionConfigured ?? false;

  return (
    <div className="space-y-5">
      <div className="rounded-lg border border-border bg-surface p-4">
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
          <div className="space-y-1 text-sm">
            <p className="font-medium">Rent settles to your account, not ours.</p>
            <p className="text-muted-foreground">
              You connect your own Stripe or Paystack account and money goes straight to it. This
              platform never holds a balance and never pays it on to you.
            </p>
          </div>
        </div>
      </div>

      {!encryptionConfigured && !query.isLoading ? (
        <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-4">
          <div className="flex items-start gap-3">
            <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />
            <div className="space-y-1 text-sm">
              <p className="font-medium">This deployment cannot store payment credentials.</p>
              <p className="text-muted-foreground">
                Keys are encrypted before they are saved, and no encryption key is configured on the
                server. Nothing here will work until an administrator sets{" "}
                <code className="rounded bg-muted px-1 py-0.5 text-xs">SECRETS_ENCRYPTION_KEY</code>
                . Credentials are never stored in plain text as a fallback.
              </p>
            </div>
          </div>
        </div>
      ) : null}

      <QueryState
        isLoading={query.isLoading}
        error={query.error}
        onRetry={() => void query.refetch()}
      >
        <div className="space-y-4">
          {PROVIDERS.map((provider) => (
            <ProviderCard
              key={provider.key}
              provider={provider}
              existing={connected.find((row) => row.gateway === provider.key)}
              disabled={!encryptionConfigured}
            />
          ))}
        </div>
      </QueryState>

      <div className="rounded-lg border border-border p-4 text-sm">
        <p className="text-xs uppercase tracking-[0.14em] text-muted-foreground">
          One more step, in the provider&rsquo;s dashboard
        </p>
        <p className="mt-2 text-muted-foreground">
          Add a webhook pointing at this address, or payments will be taken and never appear on a
          tenant&rsquo;s ledger. A payment is only recorded when the provider tells us it happened.
        </p>
        <code className="mt-2 block break-all rounded bg-muted px-2 py-1.5 text-xs">
          {typeof window === "undefined" ? "" : window.location.origin.replace(/:\d+$/, "")}
          /webhooks/payments/&lt;stripe|paystack&gt;
        </code>
      </div>
    </div>
  );
}

function ProviderCard({
  provider,
  existing,
  disabled,
}: {
  provider: (typeof PROVIDERS)[number];
  existing:
    | { gateway: string; secretKeyHint: string; active: boolean; connectedAt: string }
    | undefined;
  disabled: boolean;
}) {
  const connect = useConnectPaymentGateway();
  const [secretKey, setSecretKey] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [active, setActive] = useState(existing?.active ?? true);
  const [editing, setEditing] = useState(false);

  const canSubmit =
    secretKey.trim().length >= 16 &&
    (!provider.needsWebhookSecret || webhookSecret.trim().length >= 8);

  function submit() {
    connect.mutate(
      {
        gateway: provider.key,
        secretKey: secretKey.trim(),
        ...(webhookSecret.trim() ? { webhookSecret: webhookSecret.trim() } : {}),
        active,
      },
      {
        onSuccess: () => {
          // Cleared immediately. A secret key sitting in component state after
          // it has been saved is one screenshot away from being shared.
          setSecretKey("");
          setWebhookSecret("");
          setEditing(false);
        },
      },
    );
  }

  return (
    <div className="rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <CreditCard className="h-5 w-5 text-muted-foreground" />
          <div>
            <p className="font-medium">{provider.name}</p>
            <p className="text-xs text-muted-foreground">
              {provider.currency} · {provider.market}
            </p>
          </div>
        </div>

        {existing ? (
          <div className="text-right text-xs">
            <p className="tabular font-medium">{existing.secretKeyHint}</p>
            <p className="text-muted-foreground">
              {existing.active ? "Collecting" : "Paused"} · connected{" "}
              {new Date(existing.connectedAt).toLocaleDateString("en-GB")}
            </p>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Not connected</p>
        )}
      </div>

      {editing || !existing ? (
        <div className="mt-4 space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor={`${provider.key}-key`}>Secret key</Label>
            <Input
              id={`${provider.key}-key`}
              type="password"
              autoComplete="off"
              placeholder={provider.keyHint}
              value={secretKey}
              disabled={disabled || connect.isPending}
              onChange={(event) => setSecretKey(event.target.value)}
            />
          </div>

          {provider.needsWebhookSecret ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${provider.key}-webhook`}>Webhook signing secret</Label>
              <Input
                id={`${provider.key}-webhook`}
                type="password"
                autoComplete="off"
                placeholder={provider.webhookHint}
                value={webhookSecret}
                disabled={disabled || connect.isPending}
                onChange={(event) => setWebhookSecret(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Stripe shows this once, when you create the webhook. Without it a payment cannot be
                verified and will not be recorded.
              </p>
            </div>
          ) : null}

          <div className="flex items-center justify-between rounded-lg border border-border p-3">
            <div>
              <p className="text-sm font-medium">Collect payments</p>
              <p className="text-xs text-muted-foreground">
                Turn off to stop offering this to tenants without removing the key.
              </p>
            </div>
            <Switch checked={active} onCheckedChange={setActive} disabled={disabled} />
          </div>

          {connect.isError ? (
            <p className="text-sm text-destructive">{connect.error.message}</p>
          ) : null}

          <div className="flex gap-2">
            <Button
              className="h-11"
              disabled={disabled || !canSubmit || connect.isPending}
              onClick={submit}
            >
              {connect.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
              {existing ? "Replace key" : "Connect"}
            </Button>
            {existing ? (
              <Button variant="ghost" className="h-11" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <Button variant="outline" className="mt-4 h-11" onClick={() => setEditing(true)}>
          Replace key
        </Button>
      )}
    </div>
  );
}
