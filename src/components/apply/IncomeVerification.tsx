import { useState } from "react";
import { CheckCircle2, Landmark } from "lucide-react";
import { Button } from "@/components/ui/button";
import { describeApiError } from "@/lib/form-errors";
import { useExchangeIncomeToken, useIncomeLinkToken } from "@/lib/queries";

const PLAID_SCRIPT = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";

interface PlaidHandler {
  open: () => void;
  exit: () => void;
  destroy: () => void;
}

interface PlaidFactory {
  create(options: {
    token: string;
    onSuccess: (publicToken: string) => void;
    onExit: (error: { display_message?: string; error_message?: string } | null) => void;
  }): PlaidHandler;
}

function loadPlaid(): Promise<PlaidFactory> {
  const existing = (globalThis as { Plaid?: PlaidFactory }).Plaid;
  if (existing) return Promise.resolve(existing);

  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = PLAID_SCRIPT;
    script.async = true;
    script.onload = () => {
      const factory = (globalThis as { Plaid?: PlaidFactory }).Plaid;
      if (factory) resolve(factory);
      else reject(new Error("The bank connection could not start."));
    };
    script.onerror = () => reject(new Error("The bank connection could not be loaded."));
    document.head.appendChild(script);
  });
}

export function IncomeVerification({
  applicationId,
  resumeToken,
  onVerified,
}: {
  applicationId: string;
  resumeToken: string;
  onVerified: (amount: string, employer: string | null) => void;
}) {
  const [state, setState] = useState<"idle" | "opening" | "checking" | "done" | "skipped">("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);

  const createToken = useIncomeLinkToken();
  const exchange = useExchangeIncomeToken();

  async function start() {
    setMessage(null);
    setState("opening");
    try {
      const session = await createToken.mutateAsync({ applicationId, resumeToken });
      const plaid = await loadPlaid();

      const handler = plaid.create({
        token: session.linkToken,
        onSuccess: (publicToken) => {
          setState("checking");
          exchange
            .mutateAsync({ applicationId, resumeToken, publicToken })
            .then((result) => {
              if (result.status === "verified" && result.amount) {
                setSummary(
                  `${result.employerName ? `${result.employerName} · ` : ""}${result.amount} ${
                    result.currency ?? ""
                  } a month`,
                );
                setState("done");
                onVerified(result.amount, result.employerName);
              } else {
                setState("idle");
                setMessage(
                  "We could not find regular income on that account. You can type your income instead.",
                );
              }
            })
            .catch((cause: unknown) => {
              setState("idle");
              setMessage(describeApiError(cause));
            });
        },
        onExit: (error) => {
          setState((current) => (current === "checking" ? current : "idle"));
          if (error?.display_message || error?.error_message) {
            setMessage(error.display_message ?? error.error_message ?? null);
          }
        },
      });

      handler.open();
    } catch (cause) {
      setState("idle");
      setMessage(cause instanceof Error ? cause.message : describeApiError(cause));
    }
  }

  if (state === "done") {
    return (
      <div className="rounded-lg border border-paid/40 bg-paid-soft/40 p-3">
        <div className="flex items-center gap-2 text-sm font-medium text-paid">
          <CheckCircle2 className="h-4 w-4" aria-hidden />
          Income confirmed
        </div>
        {summary ? <p className="mt-1 text-xs text-muted-foreground">{summary}</p> : null}
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-border p-3">
      <div className="flex items-start gap-2">
        <Landmark className="mt-0.5 h-4 w-4 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">Confirm your income automatically</div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Connect your bank for a moment and we read only your regular income and employer. We
            never see your login, and we do not keep a connection to your account.
          </p>
          <Button
            type="button"
            variant="outline"
            className="mt-2 h-11 w-full sm:w-auto"
            disabled={state === "opening" || state === "checking"}
            onClick={() => void start()}
          >
            {state === "opening"
              ? "Opening…"
              : state === "checking"
                ? "Checking…"
                : "Connect my bank"}
          </Button>
          {message ? <p className="mt-2 text-xs text-overdue">{message}</p> : null}
          <p className="mt-2 text-xs text-muted-foreground">
            Optional. You can simply type your income below instead.
          </p>
        </div>
      </div>
    </div>
  );
}
