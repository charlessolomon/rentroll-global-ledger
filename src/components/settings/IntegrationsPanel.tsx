import { CheckCircle2, CircleAlert, CircleDashed } from "lucide-react";
import { Pill } from "@/components/kit/Pill";
import { QueryState } from "@/components/kit/QueryState";
import { Skeleton } from "@/components/ui/skeleton";
import { useProviderStatus } from "@/lib/queries";

function StatusIcon({ configured }: { configured: boolean }) {
  return configured ? (
    <CheckCircle2 className="h-4 w-4 text-paid" aria-hidden />
  ) : (
    <CircleDashed className="h-4 w-4 text-muted-foreground" aria-hidden />
  );
}

export function IntegrationsPanel() {
  const { data, isLoading, error, refetch } = useProviderStatus();

  return (
    <section className="max-w-2xl space-y-5">
      <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
        <h2 className="font-display text-base font-semibold">Connected services</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          These are configured once for the whole platform, as environment variables on the server.
          Nothing here is editable in the browser: an API key in a web page is a key you have given
          away.
        </p>
      </div>

      <QueryState
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        skeleton={<Skeleton className="h-64 w-full rounded-xl" />}
      >
        {data ? (
          <>
            <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
              <h3 className="font-display text-sm font-semibold">Screening</h3>
              <ul className="mt-3 space-y-3">
                {data.screening.map((provider) => (
                  <li key={provider.key} className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                        <StatusIcon configured={provider.configured} />
                        {provider.name}
                        {provider.environment ? (
                          <Pill tone={provider.environment === "production" ? "paid" : "due"}>
                            {provider.environment}
                          </Pill>
                        ) : null}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {provider.purposes.map((purpose) => (
                          <span
                            key={purpose}
                            className="rounded bg-muted px-1.5 py-0.5 text-[0.7rem] text-muted-foreground"
                          >
                            {purpose === "tenant" ? "rental applicants" : "vendors and staff"}
                          </span>
                        ))}
                      </div>
                      {provider.note ? (
                        <p
                          className={
                            provider.configured
                              ? "mt-1 flex items-start gap-1.5 text-xs text-overdue"
                              : "mt-1 text-xs text-muted-foreground"
                          }
                        >
                          {provider.configured ? (
                            <CircleAlert className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                          ) : null}
                          {provider.note}
                        </p>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
              <h3 className="font-display text-sm font-semibold">Income verification</h3>
              <div className="mt-3 flex flex-wrap items-center gap-2 text-sm font-medium">
                <StatusIcon configured={data.income.configured} />
                {data.income.provider}
                <Pill tone={data.income.environment === "production" ? "paid" : "due"}>
                  {data.income.environment}
                </Pill>
              </div>
              {data.income.note ? (
                <p className="mt-1 text-xs text-muted-foreground">{data.income.note}</p>
              ) : null}
            </div>

            <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
              <h3 className="font-display text-sm font-semibold">Messaging</h3>
              <ul className="mt-3 space-y-2 text-sm">
                <li className="flex items-center gap-2">
                  <StatusIcon configured={data.messaging.emailConfigured} />
                  Email
                </li>
                <li className="flex items-center gap-2">
                  <StatusIcon configured={data.messaging.smsConfigured} />
                  SMS — United States tenants
                </li>
                <li className="flex items-center gap-2">
                  <StatusIcon configured={data.messaging.whatsappConfigured} />
                  WhatsApp — Nigerian tenants
                </li>
              </ul>
              {data.messaging.note ? (
                <p className="mt-2 flex items-start gap-1.5 text-xs text-overdue">
                  <CircleAlert className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                  {data.messaging.note}
                </p>
              ) : null}
            </div>
          </>
        ) : null}
      </QueryState>
    </section>
  );
}
