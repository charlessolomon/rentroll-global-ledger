import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import {
  Bell, Building, Globe2, Languages, Mail, MessageSquare, Smartphone, Sparkles, Wand2,
} from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { SectionHeading } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { listJurisdictionsFor } from "@/data";
import { useSession } from "@/lib/session-context";

export const Route = createFileRoute("/app/settings")({
  head: () => ({
    meta: [
      { title: "Settings | Rentroll" },
      {
        name: "description",
        content:
          "Organisation details, jurisdictions, notification channels for email, SMS and WhatsApp, and the AI drafting assistant.",
      },
      { property: "og:title", content: "Settings | Rentroll" },
      {
        property: "og:description",
        content: "Organisation profile, local rules in use, notifications and AI drafting help.",
      },
    ],
  }),
  component: SettingsPage,
});

const CHANNELS = [
  { key: "email", label: "Email", icon: Mail, detail: "Receipts, statements and notices", on: true },
  { key: "sms", label: "SMS", icon: Smartphone, detail: "Rent reminders where data is thin", on: true },
  { key: "whatsapp", label: "WhatsApp", icon: MessageSquare, detail: "Preferred by most Lagos tenants", on: true },
  { key: "push", label: "In app", icon: Bell, detail: "Work orders and approvals", on: false },
];

const EVENTS = [
  { key: "rent_due", label: "Rent falling due", detail: "Sent 7 days before the due date" },
  { key: "rent_late", label: "Rent late", detail: "Sent the day after the due date, then weekly" },
  { key: "receipt", label: "Payment received", detail: "Receipt to the tenant, copy to the owner" },
  { key: "lease_expiry", label: "Tenancy ending", detail: "Sent at the start of the local notice period" },
  { key: "workorder", label: "Repair progress", detail: "When a job is assigned, started and closed" },
  { key: "compliance", label: "Statutory deadline", detail: "Registration, stamp duty and deposit deadlines" },
];

function SettingsPage() {
  const { organisation } = useSession();
  const jurisdictions = organisation ? listJurisdictionsFor(organisation.id) : [];
  const [prompt, setPrompt] = useState(
    "Write a polite rent reminder to a tenant in Lagos who is 12 days late, mention the WhatsApp payment link.",
  );

  return (
    <AppShell title="Settings" subtitle="Your organisation, how you talk to people, and where AI helps">
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-6">
          <div>
            <SectionHeading title="Organisation" description="Shown on receipts, statements and tenancy packs" />
            <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Trading name" defaultValue={organisation?.name ?? ""} />
                <Field label="Legal name" defaultValue={organisation?.legalName ?? ""} />
                <Field label="Country of registration" defaultValue={organisation?.country ?? ""} />
                <Field label="Reporting currency" defaultValue={organisation?.reportingCurrency ?? ""} />
              </div>
              <p className="mt-3 text-xs text-muted-foreground">Naira and dollar figures are kept apart. A display currency in the top bar converts for reading only, and the rate used is shown on hover.</p>
              <Button size="sm" className="mt-4">
                Save organisation
              </Button>
            </div>
          </div>

          <div>
            <SectionHeading
              title="Notifications"
              description="Pick the channels that suit each market, then choose what triggers a message"
            />
            <div className="grid gap-3 sm:grid-cols-2">
              {CHANNELS.map((channel) => {
                const Icon = channel.icon;
                return (
                  <div
                    key={channel.key}
                    className="flex items-start gap-3 rounded-xl border border-border bg-card p-4 shadow-plate"
                  >
                    <span className="mt-0.5 rounded-full bg-muted p-1.5 text-muted-foreground">
                      <Icon className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium">{channel.label}</div>
                      <p className="text-xs text-muted-foreground">{channel.detail}</p>
                    </div>
                    <Switch defaultChecked={channel.on} />
                  </div>
                );
              })}
            </div>

            <ul className="mt-3 divide-y divide-border overflow-hidden rounded-xl border border-border bg-card shadow-plate">
              {EVENTS.map((event) => (
                <li key={event.key} className="flex items-center gap-3 px-5 py-3.5">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium">{event.label}</div>
                    <p className="text-xs text-muted-foreground">{event.detail}</p>
                  </div>
                  <Switch defaultChecked />
                </li>
              ))}
            </ul>
          </div>

          <div>
            <SectionHeading
              title="AI drafting assistant"
              description="Drafts notices, reminders and listing copy. Nothing is sent until you read it."
            />
            <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
              <Label htmlFor="ai-prompt" className="text-xs uppercase tracking-[0.12em] text-muted-foreground">
                Ask for a draft
              </Label>
              <Textarea
                id="ai-prompt"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                rows={3}
                className="mt-2"
              />
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm">
                  <Wand2 className="mr-1.5 h-4 w-4" /> Draft it
                </Button>
                <Button size="sm" variant="outline">
                  Rent reminder
                </Button>
                <Button size="sm" variant="outline">
                  Listing description
                </Button>
                <Button size="sm" variant="outline">
                  Adverse action notice
                </Button>
              </div>
              <ul className="mt-4 space-y-2 text-xs text-muted-foreground">
                <li className="flex items-start gap-2">
                  <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  Drafts follow the local rules of the property they concern, including notice periods and required
                  wording.
                </li>
                <li className="flex items-start gap-2">
                  <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  A person always approves before anything leaves the building, and the approval is logged.
                </li>
              </ul>
            </div>
          </div>
        </div>

        <aside className="space-y-4">
          <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <h3 className="flex items-center gap-2 font-display text-sm font-semibold">
              <Globe2 className="h-4 w-4" /> Jurisdictions in use
            </h3>
            <ul className="mt-3 space-y-3 text-sm">
              {jurisdictions.map((j) => (
                <li key={j.code}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{j.label}</span>
                    <Pill tone="muted">{j.currency}</Pill>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Notice {j.noticePeriodDays} days · dates as {j.dateFormat}
                  </p>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <h3 className="flex items-center gap-2 font-display text-sm font-semibold">
              <Languages className="h-4 w-4" /> Language and wording
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Rentroll writes in plain English and prefers the local word for a thing, so a Lagos manager reads
              "caution deposit" while a Houston manager reads "security deposit".
            </p>
          </div>

          <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <h3 className="flex items-center gap-2 font-display text-sm font-semibold">
              <Building className="h-4 w-4" /> Data boundary
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Records never cross organisations. Switching organisation in the top bar loads a separate world of
              buildings, people and money.
            </p>
          </div>
        </aside>
      </div>
    </AppShell>
  );
}

function Field({ label, defaultValue }: { label: string; defaultValue: string }) {
  return (
    <div>
      <Label className="text-xs uppercase tracking-[0.12em] text-muted-foreground">{label}</Label>
      <Input defaultValue={defaultValue} className="mt-1.5" />
    </div>
  );
}
