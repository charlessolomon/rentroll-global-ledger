import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { BadgeCheck, Loader2, Save, Sparkles, TriangleAlert } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { SectionHeading } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { QueryState } from "@/components/kit/QueryState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { InboundEmailPanel } from "@/components/settings/InboundEmailPanel";
import { IntegrationsPanel } from "@/components/settings/IntegrationsPanel";
import { PaymentGatewayPanel } from "@/components/settings/PaymentGatewayPanel";
import {
  useAiSettings,
  useJurisdictions,
  useLicences,
  useNotificationTemplates,
  useOrganisationDetail,
  useSaveAiSettings,
  useSaveOrganisation,
  useSaveTemplate,
  type AiSettings,
  type NotificationTemplate,
} from "@/lib/queries";
import { useCan, useSession } from "@/lib/session-context";
import { formatDate } from "@/lib/portfolio";

export const Route = createFileRoute("/app/settings")({
  head: () => ({
    meta: [
      { title: "Settings | Rentroll" },
      {
        name: "description",
        content:
          "Organisation profile and branding, licence registration, notification templates and AI features.",
      },
    ],
  }),
  component: SettingsPage,
});

const ALERT_LABELS: Record<string, string> = {
  rent_due_90: "Rent due — 90 days",
  rent_due_60: "Rent due — 60 days",
  rent_due_30: "Rent due — 30 days",
  rent_due_14: "Rent due — 14 days",
  rent_due_7: "Rent due — 7 days",
  rent_due_3: "Rent due — 3 days",
  payment_received: "Payment received",
  part_payment_received: "Part payment received",
  tenancy_expiring_120: "Agreement ending — 120 days",
  tenancy_expiring_90: "Agreement ending — 90 days",
  tenancy_expiring_60: "Agreement ending — 60 days",
  application_incomplete_24: "Application unfinished — 24 hours",
  application_incomplete_72: "Application unfinished — 72 hours",
  work_order_status: "Repair status changed",
  compliance_due_30: "Compliance deadline — 30 days",
  compliance_due_7: "Compliance deadline — 7 days",
};

const AI_FEATURES: Array<{
  key: keyof Omit<AiSettings, "updatedAt">;
  label: string;
  help: string;
}> = [
  {
    key: "draftMessage",
    label: "Draft a message",
    help: "Compose a reminder on any tenancy with money owed, with a tone and language selector.",
  },
  {
    key: "applicationSummary",
    label: "Application summary",
    help: "A plain-language description of an application. Never scores, rates, ranks or recommends.",
  },
  {
    key: "maintenanceTriage",
    label: "Maintenance triage",
    help: "Suggests category, urgency and trade from a photograph. Always editable.",
  },
  {
    key: "explainClause",
    label: "Explain this clause",
    help: "Plain English for any lease clause. Available to tenants too.",
  },
  {
    key: "portfolioQuery",
    label: "Ask about the portfolio",
    help: "Plain-language questions in the command palette, answered as a filtered table.",
  },
  {
    key: "statementNotes",
    label: "Statement notes",
    help: "A drafted paragraph explaining an owner's period.",
  },
  {
    key: "listingDescription",
    label: "Listing description",
    help: "Generated from a unit's recorded facts.",
  },
];

function SettingsPage() {
  const canEdit = useCan("org.settings");
  // The organisation summary is exposed alongside the session rather than on
  // it, because a person may belong to several and the active one is chosen.
  const { organisation } = useSession();

  return (
    <AppShell title="Settings" subtitle={organisation?.name}>
      {!canEdit ? (
        <div className="rounded-xl border border-border bg-elevated p-6 text-sm text-muted-foreground">
          Your role does not include organisation settings. An administrator can change that.
        </div>
      ) : (
        <Tabs defaultValue="organisation">
          <div className="-mx-1 overflow-x-auto px-1 pb-1">
            <TabsList className="w-max justify-start">
              <TabsTrigger value="organisation">Organisation</TabsTrigger>
              <TabsTrigger value="licence">Licence</TabsTrigger>
              <TabsTrigger value="notifications">Notifications</TabsTrigger>
              <TabsTrigger value="payments">Payments</TabsTrigger>
              <TabsTrigger value="ai">AI</TabsTrigger>
              <TabsTrigger value="jurisdictions">Jurisdictions</TabsTrigger>
              <TabsTrigger value="inbox">Application inbox</TabsTrigger>
              <TabsTrigger value="integrations">Connected services</TabsTrigger>
            </TabsList>
          </div>

          <TabsContent value="organisation" className="mt-5">
            <OrganisationPanel />
          </TabsContent>
          <TabsContent value="licence" className="mt-5">
            <LicencePanel />
          </TabsContent>
          <TabsContent value="notifications" className="mt-5">
            <NotificationsPanel />
          </TabsContent>
          <TabsContent value="payments" className="mt-5">
            <PaymentGatewayPanel />
          </TabsContent>
          <TabsContent value="ai" className="mt-5">
            <AiPanel />
          </TabsContent>
          <TabsContent value="jurisdictions" className="mt-5">
            <JurisdictionsPanel />
          </TabsContent>
          <TabsContent value="inbox" className="mt-5">
            <InboundEmailPanel />
          </TabsContent>
          <TabsContent value="integrations" className="mt-5">
            <IntegrationsPanel />
          </TabsContent>
        </Tabs>
      )}
    </AppShell>
  );
}

/**
 * Organisation profile and brand.
 *
 * TWO LEVELS OF BRANDING. What is edited here is the CUSTOMER's brand — the one
 * a tenant sees at the top of a receipt or a public application form. The
 * Rentroll platform brand is not editable and is not represented here.
 */
function OrganisationPanel() {
  const { data, isLoading, error, refetch } = useOrganisationDetail();
  const mutation = useSaveOrganisation();

  const [form, setForm] = useState({
    name: "",
    legalName: "",
    brandColor: "#1F5C4A",
    supportEmail: "",
    supportPhone: "",
  });

  // Seed the form once the record arrives. Without this the inputs are
  // controlled-but-empty and the first keystroke wipes the loaded values.
  useEffect(() => {
    if (!data) return;
    setForm({
      name: (data["name"] as string) ?? "",
      legalName: (data["legalName"] as string) ?? (data["legal_name"] as string) ?? "",
      brandColor: (data["brandColor"] as string) ?? (data["brand_color"] as string) ?? "#1F5C4A",
      supportEmail: (data["supportEmail"] as string) ?? (data["support_email"] as string) ?? "",
      supportPhone: (data["supportPhone"] as string) ?? (data["support_phone"] as string) ?? "",
    });
  }, [data]);

  return (
    <QueryState
      isLoading={isLoading}
      error={error}
      onRetry={() => void refetch()}
      skeleton={<Skeleton className="h-64 w-full rounded-xl" />}
    >
      <section className="max-w-2xl rounded-xl border border-border bg-card p-5 shadow-plate">
        <SectionHeading
          title="Your organisation"
          description="This is what tenants and owners see on receipts, statements and public forms — not Rentroll."
        />
        <div className="space-y-4">
          <Field label="Trading name" id="org-name">
            <Input
              id="org-name"
              value={form.name}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
            />
          </Field>
          <Field label="Legal name" id="org-legal">
            <Input
              id="org-legal"
              value={form.legalName}
              onChange={(event) => setForm({ ...form, legalName: event.target.value })}
            />
          </Field>
          <Field label="Brand colour" id="org-colour">
            <div className="flex items-center gap-2">
              <input
                id="org-colour"
                type="color"
                value={form.brandColor}
                onChange={(event) => setForm({ ...form, brandColor: event.target.value })}
                className="h-10 w-14 cursor-pointer rounded-md border border-input"
              />
              <Input
                value={form.brandColor}
                onChange={(event) => setForm({ ...form, brandColor: event.target.value })}
                className="font-mono"
              />
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Paid, due and overdue keep their own colours regardless, so money status never reads
              as branding.
            </p>
          </Field>
          <Field label="Support email" id="org-email">
            <Input
              id="org-email"
              type="email"
              value={form.supportEmail}
              onChange={(event) => setForm({ ...form, supportEmail: event.target.value })}
            />
          </Field>
          <Field label="Support phone" id="org-phone">
            <Input
              id="org-phone"
              value={form.supportPhone}
              onChange={(event) => setForm({ ...form, supportPhone: event.target.value })}
            />
          </Field>

          {mutation.error ? (
            <p role="alert" className="text-sm text-overdue">
              {mutation.error.message}
            </p>
          ) : null}

          <Button
            onClick={() =>
              mutation.mutate({
                name: form.name,
                legalName: form.legalName,
                brandColor: form.brandColor,
                supportEmail: form.supportEmail || null,
                supportPhone: form.supportPhone || null,
              })
            }
            disabled={mutation.isPending}
          >
            {mutation.isPending ? (
              <>
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> Saving…
              </>
            ) : (
              <>
                <Save className="mr-1.5 h-4 w-4" /> Save
              </>
            )}
          </Button>
          {mutation.isSuccess ? <span className="ml-3 text-sm text-paid">Saved</span> : null}
        </div>
      </section>
    </QueryState>
  );
}

/**
 * Agent licensing (LASRERA).
 *
 * About the customer, captured at onboarding. The expiry drives the badge on
 * their public forms and the 60/30-day admin warnings.
 */
function LicencePanel() {
  const { data, isLoading, error, refetch } = useLicences();
  const licences = data?.licences ?? [];

  return (
    <QueryState
      isLoading={isLoading}
      error={error}
      onRetry={() => void refetch()}
      skeleton={<Skeleton className="h-40 w-full rounded-xl" />}
    >
      <section className="max-w-2xl rounded-xl border border-border bg-card p-5 shadow-plate">
        <SectionHeading
          title="Licence registration"
          description="Shown as a badge on your public application forms and listings."
        />
        {licences.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No licence recorded. Add one to display a registered badge to applicants.
          </p>
        ) : (
          <ul className="space-y-3">
            {licences.map((licence) => (
              <li
                key={licence.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3"
              >
                <div>
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <BadgeCheck className="h-4 w-4 text-paid" aria-hidden />
                    {licence.body}
                  </div>
                  <div className="font-mono text-xs text-muted-foreground">
                    {licence.registrationNumber}
                  </div>
                </div>
                <div className="text-right">
                  <div className="tabular text-sm">{formatDate(licence.expiresOn)}</div>
                  {/* Warn at 60 and 30 days. */}
                  {licence.daysUntilExpiry < 0 ? (
                    <Pill tone="overdue">
                      <TriangleAlert className="h-3 w-3" /> Expired
                    </Pill>
                  ) : licence.daysUntilExpiry <= 30 ? (
                    <Pill tone="overdue">{licence.daysUntilExpiry} days left</Pill>
                  ) : licence.daysUntilExpiry <= 60 ? (
                    <Pill tone="due">{licence.daysUntilExpiry} days left</Pill>
                  ) : (
                    <Pill tone="paid">Valid</Pill>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </QueryState>
  );
}

/**
 * Notification templates.
 *
 * Every alert is a row. Editing a platform default creates this organisation's
 * own override rather than changing it for everyone — the badge says which one
 * is in force.
 */
function NotificationsPanel() {
  const { data, isLoading, error, refetch } = useNotificationTemplates();
  const templates = data?.templates ?? [];

  const grouped = templates.reduce<Record<string, NotificationTemplate[]>>((map, template) => {
    (map[template.alertKey] ??= []).push(template);
    return map;
  }, {});

  return (
    <QueryState
      isLoading={isLoading}
      error={error}
      onRetry={() => void refetch()}
      skeleton={<Skeleton className="h-80 w-full rounded-xl" />}
    >
      <div className="space-y-4">
        <p className="max-w-2xl text-sm text-muted-foreground">
          Annual rent needs a long runway, so its ladder starts at 90 days. Monthly rent uses 14 and
          3. Nigeria gets email and WhatsApp; the USA gets email and SMS.
        </p>
        {Object.entries(grouped).map(([alertKey, rows]) => (
          <section
            key={alertKey}
            className="rounded-xl border border-border bg-card p-5 shadow-plate"
          >
            <h3 className="font-display text-sm font-semibold">
              {ALERT_LABELS[alertKey] ?? alertKey}
            </h3>
            <div className="mt-3 space-y-3">
              {rows.map((template) => (
                <TemplateEditor
                  key={`${template.alertKey}-${template.channel}`}
                  template={template}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
    </QueryState>
  );
}

function TemplateEditor({ template }: { template: NotificationTemplate }) {
  const [body, setBody] = useState(template.body);
  const [subject, setSubject] = useState(template.subject ?? "");
  const [enabled, setEnabled] = useState(template.enabled);
  const mutation = useSaveTemplate();

  const dirty =
    body !== template.body || subject !== (template.subject ?? "") || enabled !== template.enabled;

  return (
    <div className="rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Pill tone="info">{template.channel}</Pill>
          {template.isOverride ? (
            <Pill tone="muted">Your version</Pill>
          ) : (
            <Pill tone="muted">Default</Pill>
          )}
        </div>
        <label className="flex items-center gap-2 text-xs">
          <Switch checked={enabled} onCheckedChange={setEnabled} />
          {enabled ? "On" : "Off"}
        </label>
      </div>

      {template.channel === "email" ? (
        <Input
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
          placeholder="Subject"
          className="mt-2"
          aria-label="Subject"
        />
      ) : null}

      <Textarea
        value={body}
        onChange={(event) => setBody(event.target.value)}
        rows={3}
        className="mt-2 font-mono text-xs"
        aria-label="Message body"
      />
      <p className="mt-1 text-xs text-muted-foreground">
        Placeholders such as {"{{tenant_name}}"}, {"{{amount}}"} and {"{{due_date}}"} are filled in
        when the message is sent.
      </p>

      {dirty ? (
        <Button
          size="sm"
          className="mt-2"
          disabled={mutation.isPending}
          onClick={() =>
            mutation.mutate({
              alertKey: template.alertKey,
              channel: template.channel,
              locale: template.locale,
              subject: template.channel === "email" ? subject || null : null,
              body,
              enabled,
            })
          }
        >
          {mutation.isPending ? (
            <>
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> Saving…
            </>
          ) : (
            "Save this version"
          )}
        </Button>
      ) : null}
    </div>
  );
}

function AiPanel() {
  const { data, isLoading, error, refetch } = useAiSettings();
  const mutation = useSaveAiSettings();
  const settings = data?.settings;

  return (
    <QueryState
      isLoading={isLoading}
      error={error}
      onRetry={() => void refetch()}
      skeleton={<Skeleton className="h-80 w-full rounded-xl" />}
    >
      {settings ? (
        <section className="max-w-2xl rounded-xl border border-border bg-card p-5 shadow-plate">
          <SectionHeading
            title="AI features"
            description="Each can be switched off for this organisation. Every output is labelled AI-drafted, editable before sending, and logged."
          />
          <ul className="divide-y divide-border">
            {AI_FEATURES.map((feature) => (
              <li key={feature.key} className="flex items-start justify-between gap-4 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-sm font-medium">
                    <Sparkles className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                    {feature.label}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">{feature.help}</p>
                </div>
                <Switch
                  checked={settings[feature.key]}
                  onCheckedChange={(checked) => mutation.mutate({ [feature.key]: checked })}
                  aria-label={feature.label}
                />
              </li>
            ))}
          </ul>
          {settings.updatedAt ? (
            <p className="mt-3 text-xs text-muted-foreground">
              Last changed {formatDate(settings.updatedAt)}
            </p>
          ) : null}
        </section>
      ) : null}
    </QueryState>
  );
}

/**
 * Jurisdictions, read-only here.
 *
 * Every rule is a row with an effective_from date — never a constant in code —
 * so this panel reports what is in force rather than offering a free-text field
 * that would let someone invent a cap.
 */
function JurisdictionsPanel() {
  const { data, isLoading, error, refetch } = useJurisdictions();
  const jurisdictions = data?.jurisdictions ?? [];

  return (
    <QueryState
      isLoading={isLoading}
      error={error}
      onRetry={() => void refetch()}
      skeleton={<Skeleton className="h-64 w-full rounded-xl" />}
    >
      <div className="grid gap-4 md:grid-cols-2">
        {jurisdictions.map((jurisdiction) => (
          <section
            key={jurisdiction.code}
            className="rounded-xl border border-border bg-card p-5 shadow-plate"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold">{jurisdiction.label}</h3>
              <Pill tone="info">{jurisdiction.currency}</Pill>
            </div>
            {jurisdiction.rule ? (
              <dl className="mt-3 space-y-1.5 text-sm">
                <RuleRow
                  label="Notice period"
                  value={`${jurisdiction.rule.noticePeriodDays} days`}
                />
                {jurisdiction.rule.depositCapMonths ? (
                  <RuleRow
                    label="Deposit cap"
                    value={`${Number(jurisdiction.rule.depositCapMonths)} months`}
                  />
                ) : null}
                <RuleRow
                  label="Screening"
                  value={jurisdiction.rule.screeningEnabled ? "Required" : "Not applicable"}
                />
                <RuleRow
                  label="Identity check"
                  value={
                    jurisdiction.rule.identityVerificationEnabled ? "Available" : "Not applicable"
                  }
                />
                <RuleRow
                  label="Registration"
                  value={
                    jurisdiction.rule.tenancyRegistrationEnabled ? "Required" : "Not applicable"
                  }
                />
                <RuleRow label="Retention" value={`${jurisdiction.rule.retentionYears} years`} />
                <RuleRow
                  label="In force from"
                  value={formatDate(jurisdiction.rule.effectiveFrom)}
                />
              </dl>
            ) : (
              <p className="mt-2 text-xs text-muted-foreground">
                No rule set is in force on today's date.
              </p>
            )}
          </section>
        ))}
      </div>
    </QueryState>
  );
}

function RuleRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium">{value}</dd>
    </div>
  );
}

function Field({ label, id, children }: { label: string; id: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}
