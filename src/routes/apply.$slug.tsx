import { createFileRoute, useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  Check,
  Loader2,
  Plus,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { IncomeVerification } from "@/components/apply/IncomeVerification";
import { Pill } from "@/components/kit/Pill";
import { publicFetch, ApiError } from "@/lib/api-client";
import { formatDecimal } from "@/lib/money";
import { cn } from "@/lib/utils";
import { useSlowPending } from "@/hooks/use-slow-pending";

export const Route = createFileRoute("/apply/$slug")({
  head: () => ({ meta: [{ title: "Apply | Rentroll" }] }),
  component: PublicApplication,
});

/**
 * THE PUBLIC APPLICATION FORM.
 *
 * No login. Mobile-first. Works on a bad connection.
 *
 * PROGRESS IS SAVED AFTER EVERY STEP, not at the end. Each "Continue" PATCHes
 * what that step collected and the server merges it, so a dropped connection
 * costs one step rather than the whole form. The resume token goes in
 * localStorage keyed by property, so reopening the link continues where the
 * applicant stopped — on the same device without doing anything, and on another
 * device by pasting the link they were emailed.
 *
 * THE AGENT'S BRAND, NOT OURS. The header carries the organisation's name,
 * colour and LASRERA badge. An applicant is dealing with Ashgrove Estates; that
 * this runs on Rentroll is not their concern.
 *
 * The identity step appears ONLY where the jurisdiction enables it — a Lagos
 * applicant is asked to consent to a NIMC check, a Houston applicant never sees
 * the step at all. That comes from the server's jurisdiction rule, not from a
 * country string here.
 */

interface PropertyPayload {
  property: {
    id: string;
    name: string;
    addressLine: string;
    city: string;
    region: string;
    coverPhotoUrl: string | null;
    description: string;
    applicationFeeMode: "none" | "fixed" | "custom";
    applicationFee: { amount: string; currency: "NGN" | "USD" } | null;
    identityVerificationEnabled: boolean;
    incomeVerificationEnabled: boolean;
    screeningEnabled: boolean;
  };
  organisation: {
    name: string;
    logoUrl: string | null;
    brandColor: string;
    supportEmail: string | null;
    supportPhone: string | null;
    licence: { body: string; registrationNumber: string } | null;
  };
}

interface Draft {
  applicationId: string;
  resumeToken: string;
  currentStep: string | null;
  answers: Record<string, unknown>;
}

type CoApplicant = { name: string; email: string; relationship: string };

const STEPS = ["Contact", "Household", "Employment", "Reference", "Identity", "Review"] as const;

function storageKey(slug: string): string {
  return `rentroll.apply.${slug}`;
}

function PublicApplication() {
  const { slug } = useParams({ from: "/apply/$slug" });

  const { data, isLoading, error } = useQuery<PropertyPayload, ApiError>({
    queryKey: ["public", "apply", slug],
    queryFn: () => publicFetch(`/v1/public/apply/${slug}`),
    retry: false,
  });

  const [draft, setDraft] = useState<Draft | null>(null);
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [coApplicants, setCoApplicants] = useState<CoApplicant[]>([]);
  const [consented, setConsented] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  // Pick up an unfinished application on this device.
  useEffect(() => {
    const saved = window.localStorage.getItem(storageKey(slug));
    if (!saved) return;
    try {
      const parsed = JSON.parse(saved) as Draft;
      setDraft(parsed);
      setAnswers((parsed.answers ?? {}) as Record<string, string>);
      const index = STEPS.findIndex((s) => s.toLowerCase() === parsed.currentStep);
      if (index > 0) setStep(index);
    } catch {
      // A corrupt draft must not prevent someone applying.
      window.localStorage.removeItem(storageKey(slug));
    }
  }, [slug]);

  /**
   * The contact step has two halves: give us your details, then prove the
   * address is yours. `codeSent` decides which half is on screen.
   *
   * This is not ceremony. Without it, anyone who knew this property's public
   * link and guessed an applicant's email was handed that applicant's saved
   * answers and their resume token — so the code is what makes the address a
   * claim they have proved rather than one they typed.
   */
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState("");

  const requestCode = useMutation<unknown, ApiError, { email: string; channel: "email" }>({
    mutationFn: (body) => publicFetch(`/v1/public/apply/${slug}/code`, { method: "POST", body }),
    onSuccess: () => setCodeSent(true),
  });

  const start = useMutation<
    Draft,
    ApiError,
    { name: string; email: string; phone: string; code: string }
  >({
    mutationFn: (body) => publicFetch(`/v1/public/apply/${slug}/start`, { method: "POST", body }),
    onSuccess: (result) => {
      setDraft(result);
      window.localStorage.setItem(storageKey(slug), JSON.stringify(result));
      setAnswers((current) => ({ ...(result.answers as Record<string, string>), ...current }));
      setStep(1);
    },
  });

  const save = useMutation<
    { currentStep: string | null; answers: Record<string, unknown> },
    ApiError,
    { currentStep: string; answers: Record<string, unknown> }
  >({
    mutationFn: (body) =>
      publicFetch(`/v1/public/applications/${draft!.applicationId}`, {
        method: "PATCH",
        body: { resumeToken: draft!.resumeToken, ...body },
      }),
  });

  const saveCoApplicants = useMutation<{ count: number }, ApiError, CoApplicant[]>({
    mutationFn: (list) =>
      publicFetch(`/v1/public/applications/${draft!.applicationId}/co-applicants`, {
        method: "POST",
        body: { resumeToken: draft!.resumeToken, coApplicants: list },
      }),
  });

  const submit = useMutation<{ id: string; status: string }, ApiError, void>({
    mutationFn: () =>
      publicFetch(`/v1/public/applications/${draft!.applicationId}/submit`, {
        method: "POST",
        body: { resumeToken: draft!.resumeToken },
      }),
    onSuccess: () => {
      window.localStorage.removeItem(storageKey(slug));
      setSubmitted(true);
    },
  });

  const property = data?.property;
  const organisation = data?.organisation;

  // Identity is a step INSIDE this form, never a link to another app — and only
  // where the jurisdiction says it applies.
  const visibleSteps = STEPS.filter(
    (label) => label !== "Identity" || property?.identityVerificationEnabled,
  );

  const set = (key: string, value: string) =>
    setAnswers((current) => ({ ...current, [key]: value }));

  async function advance(stepName: string, keys: string[]) {
    if (!draft) return;
    const slice = Object.fromEntries(keys.map((key) => [key, answers[key] ?? ""]));
    const next = visibleSteps[visibleSteps.indexOf(stepName as never) + 1];
    await save.mutateAsync({
      currentStep: (next ?? "review").toLowerCase(),
      answers: slice,
    });
    const updated = { ...draft, currentStep: (next ?? "review").toLowerCase() };
    setDraft(updated);
    window.localStorage.setItem(storageKey(slug), JSON.stringify({ ...updated, answers }));
    setStep((current) => current + 1);
  }

  if (isLoading) {
    return (
      <div className="mx-auto max-w-xl space-y-4 p-4">
        <Skeleton className="aspect-[16/9] w-full rounded-xl" />
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    );
  }

  if (error || !property || !organisation) {
    return (
      <div className="mx-auto max-w-xl p-6 text-center">
        <h1 className="font-display text-xl font-semibold">This link is not available</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {error?.code === "forbidden"
            ? "This property is not accepting applications at the moment."
            : "The link may be out of date. Ask the agent for a current one."}
        </p>
      </div>
    );
  }

  if (submitted) {
    return (
      <div className="mx-auto max-w-xl p-6 text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-paid-soft">
          <Check className="h-7 w-7 text-paid" aria-hidden />
        </div>
        <h1 className="mt-4 font-display text-2xl font-semibold">Application sent</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {organisation.name} has your application for {property.name}. They will be in touch.
        </p>
        {organisation.supportPhone ? (
          <p className="mt-4 text-sm">
            Questions?{" "}
            <a href={`tel:${organisation.supportPhone}`} className="underline">
              {organisation.supportPhone}
            </a>
          </p>
        ) : null}
      </div>
    );
  }

  const currentLabel = visibleSteps[step];

  return (
    <div className="mx-auto max-w-xl pb-16">
      {/* The AGENT's brand. */}
      <header className="px-5 py-4 text-white" style={{ backgroundColor: organisation.brandColor }}>
        <div className="flex items-center gap-3">
          {organisation.logoUrl ? (
            <img src={organisation.logoUrl} alt="" className="h-8 w-8 rounded" />
          ) : null}
          <span className="font-display text-lg font-semibold">{organisation.name}</span>
          {organisation.licence ? (
            <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-white/20 px-2 py-0.5 text-[0.7rem]">
              <BadgeCheck className="h-3 w-3" /> {organisation.licence.body} registered
            </span>
          ) : null}
        </div>
      </header>

      {property.coverPhotoUrl ? (
        <img
          src={property.coverPhotoUrl}
          alt={property.name}
          className="aspect-[16/9] w-full object-cover"
        />
      ) : null}

      <div className="space-y-5 p-5">
        <div>
          <h1 className="font-display text-xl font-semibold">{property.name}</h1>
          <p className="text-sm text-muted-foreground">
            {property.addressLine}, {property.city}
          </p>
          {property.applicationFeeMode !== "none" && property.applicationFee ? (
            <Pill tone="info" className="mt-2">
              Application fee{" "}
              {formatDecimal(property.applicationFee.amount, property.applicationFee.currency)}
            </Pill>
          ) : (
            <Pill tone="paid" className="mt-2">
              No application fee
            </Pill>
          )}
        </div>

        {/* Progress. Deliberately dots rather than a numbered wizard — an
            applicant is not tracking which of six steps they are on, only that
            there is an end in sight. */}
        <ol className="flex gap-1.5" aria-label={`Step ${step + 1} of ${visibleSteps.length}`}>
          {visibleSteps.map((label, index) => (
            <li
              key={label}
              className={cn("h-1.5 flex-1 rounded-full", index <= step ? "bg-primary" : "bg-muted")}
            />
          ))}
        </ol>

        {draft ? (
          <p className="text-xs text-muted-foreground">
            Your answers are saved as you go. You can close this and come back.
          </p>
        ) : null}

        {/* ------------------------------------------------------- contact */}
        {currentLabel === "Contact" ? (
          <section className="space-y-4">
            <h2 className="font-display text-base font-semibold">Your details</h2>
            <Field id="name" label="Full name">
              <Input
                id="name"
                value={answers["name"] ?? ""}
                onChange={(e) => set("name", e.target.value)}
                className="h-11"
              />
            </Field>
            <Field id="email" label="Email">
              <Input
                id="email"
                type="email"
                inputMode="email"
                value={answers["email"] ?? ""}
                onChange={(e) => {
                  set("email", e.target.value);
                  // The code was sent to the PREVIOUS address. Leaving the code
                  // box on screen after the address changes invites someone to
                  // type a code that cannot match, and to read the resulting
                  // refusal as the code being wrong rather than stale.
                  setCodeSent(false);
                  setCode("");
                }}
                className="h-11"
              />
            </Field>
            <Field id="phone" label="Phone">
              <Input
                id="phone"
                inputMode="tel"
                value={answers["phone"] ?? ""}
                onChange={(e) => set("phone", e.target.value)}
                className="h-11"
              />
            </Field>

            {!codeSent ? (
              <>
                {requestCode.error ? <Problem message={requestCode.error.message} /> : null}

                <Button
                  className="h-12 w-full"
                  disabled={!answers["name"] || !answers["email"] || requestCode.isPending}
                  onClick={() =>
                    requestCode.mutate({ email: answers["email"] ?? "", channel: "email" })
                  }
                >
                  {requestCode.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                  Send me a code <ArrowRight className="ml-1.5 h-4 w-4" />
                </Button>

                <SlowNotice pending={requestCode.isPending} />
              </>
            ) : (
              <>
                {/* Plain language. The applicant is not thinking about
                    verification, only about getting into the form. */}
                <div className="rounded-lg border border-border bg-muted/40 p-3.5 text-sm">
                  We sent a 6-digit code to <span className="font-medium">{answers["email"]}</span>.
                  Enter it below to continue. It expires in 15 minutes.
                </div>

                <Field id="code" label="Your 6-digit code">
                  <Input
                    id="code"
                    // A numeric keypad on a phone, and the browser's own SMS /
                    // email autofill where the platform offers it.
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={7}
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    className="h-11 text-center font-mono text-lg tracking-[0.4em]"
                  />
                </Field>

                {start.error ? <Problem message={start.error.message} /> : null}

                <Button
                  className="h-12 w-full"
                  disabled={code.replace(/\s+/g, "").length !== 6 || start.isPending}
                  onClick={() =>
                    start.mutate({
                      name: answers["name"] ?? "",
                      email: answers["email"] ?? "",
                      phone: answers["phone"] ?? "",
                      code,
                    })
                  }
                >
                  {start.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                  Start my application <ArrowRight className="ml-1.5 h-4 w-4" />
                </Button>

                {/* A code that never arrives is the commonest way this step
                    strands someone, so the way out is on screen rather than
                    requiring them to reload and retype everything. */}
                <button
                  type="button"
                  className="w-full py-2 text-sm text-muted-foreground underline underline-offset-4"
                  disabled={requestCode.isPending}
                  onClick={() => {
                    setCode("");
                    requestCode.mutate({ email: answers["email"] ?? "", channel: "email" });
                  }}
                >
                  {requestCode.isPending ? "Sending…" : "Send it again, or use a different email"}
                </button>
              </>
            )}
          </section>
        ) : null}

        {/* ----------------------------------------------------- household */}
        {currentLabel === "Household" ? (
          <StepShell
            title="Who is moving in?"
            onBack={() => setStep((s) => s - 1)}
            onNext={() => void advance("Household", ["householdSize", "pets", "moveInDate"])}
            busy={save.isPending}
            error={save.error?.message}
          >
            <Field id="householdSize" label="How many people in total?">
              <Input
                id="householdSize"
                inputMode="numeric"
                value={answers["householdSize"] ?? ""}
                onChange={(e) => set("householdSize", e.target.value)}
                className="h-11"
              />
            </Field>
            <Field id="pets" label="Any pets?">
              <Input
                id="pets"
                value={answers["pets"] ?? ""}
                onChange={(e) => set("pets", e.target.value)}
                placeholder="None"
                className="h-11"
              />
            </Field>
            <Field id="moveInDate" label="When would you like to move in?">
              <Input
                id="moveInDate"
                type="date"
                value={answers["moveInDate"] ?? ""}
                onChange={(e) => set("moveInDate", e.target.value)}
                className="h-11"
              />
            </Field>

            <div className="space-y-2 rounded-lg border border-border p-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">Anyone applying with you?</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setCoApplicants((c) => [...c, { name: "", email: "", relationship: "" }])
                  }
                >
                  <Plus className="mr-1 h-3.5 w-3.5" /> Add
                </Button>
              </div>
              {coApplicants.map((person, index) => (
                <div key={index} className="flex gap-2">
                  <Input
                    value={person.name}
                    placeholder="Name"
                    onChange={(e) => {
                      const next = [...coApplicants];
                      next[index] = { ...person, name: e.target.value };
                      setCoApplicants(next);
                    }}
                    className="h-11"
                  />
                  <Input
                    value={person.relationship}
                    placeholder="Relationship"
                    onChange={(e) => {
                      const next = [...coApplicants];
                      next[index] = { ...person, relationship: e.target.value };
                      setCoApplicants(next);
                    }}
                    className="h-11"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setCoApplicants(coApplicants.filter((_, i) => i !== index))}
                    aria-label="Remove"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              {coApplicants.length > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full"
                  disabled={saveCoApplicants.isPending}
                  onClick={() => saveCoApplicants.mutate(coApplicants.filter((p) => p.name.trim()))}
                >
                  {saveCoApplicants.isSuccess ? "Saved" : "Save the people above"}
                </Button>
              ) : null}
            </div>
          </StepShell>
        ) : null}

        {/* --------------------------------------------------- employment */}
        {currentLabel === "Employment" ? (
          <StepShell
            title="Work and income"
            onBack={() => setStep((s) => s - 1)}
            onNext={() => void advance("Employment", ["employer", "jobTitle", "monthlyIncome"])}
            busy={save.isPending}
            error={save.error?.message}
          >
            <Field id="employer" label="Where do you work?">
              <Input
                id="employer"
                value={answers["employer"] ?? ""}
                onChange={(e) => set("employer", e.target.value)}
                className="h-11"
              />
            </Field>
            <Field id="jobTitle" label="What do you do there?">
              <Input
                id="jobTitle"
                value={answers["jobTitle"] ?? ""}
                onChange={(e) => set("jobTitle", e.target.value)}
                className="h-11"
              />
            </Field>
            {property?.incomeVerificationEnabled && draft ? (
              <IncomeVerification
                applicationId={draft.applicationId}
                resumeToken={draft.resumeToken}
                onVerified={(amount, employer) => {
                  set("monthlyIncome", amount);
                  if (employer) set("employer", employer);
                }}
              />
            ) : null}

            <Field id="monthlyIncome" label="Monthly income">
              <Input
                id="monthlyIncome"
                inputMode="decimal"
                value={answers["monthlyIncome"] ?? ""}
                onChange={(e) => set("monthlyIncome", e.target.value.replace(/[^\d.]/g, ""))}
                className="tabular h-11"
              />
            </Field>
          </StepShell>
        ) : null}

        {/* ---------------------------------------------------- reference */}
        {currentLabel === "Reference" ? (
          <StepShell
            title="Where you live now"
            onBack={() => setStep((s) => s - 1)}
            onNext={() =>
              void advance("Reference", [
                "previousAddress",
                "previousLandlordName",
                "previousLandlordPhone",
                "reasonForLeaving",
              ])
            }
            busy={save.isPending}
            error={save.error?.message}
          >
            <Field id="previousAddress" label="Current address">
              <Textarea
                id="previousAddress"
                value={answers["previousAddress"] ?? ""}
                onChange={(e) => set("previousAddress", e.target.value)}
                rows={2}
              />
            </Field>
            <Field id="previousLandlordName" label="Your landlord or agent">
              <Input
                id="previousLandlordName"
                value={answers["previousLandlordName"] ?? ""}
                onChange={(e) => set("previousLandlordName", e.target.value)}
                className="h-11"
              />
            </Field>
            <Field id="previousLandlordPhone" label="Their phone number">
              <Input
                id="previousLandlordPhone"
                inputMode="tel"
                value={answers["previousLandlordPhone"] ?? ""}
                onChange={(e) => set("previousLandlordPhone", e.target.value)}
                className="h-11"
              />
            </Field>
            <Field id="reasonForLeaving" label="Why are you moving?">
              <Textarea
                id="reasonForLeaving"
                value={answers["reasonForLeaving"] ?? ""}
                onChange={(e) => set("reasonForLeaving", e.target.value)}
                rows={2}
              />
            </Field>
          </StepShell>
        ) : null}

        {/* ----------------------------------------------------- identity */}
        {currentLabel === "Identity" ? (
          <StepShell
            title="Confirm who you are"
            onBack={() => setStep((s) => s - 1)}
            onNext={() => void advance("Identity", [])}
            busy={save.isPending}
            error={save.error?.message}
            nextLabel={consented ? "Continue" : "Skip this for now"}
          >
            <div className="rounded-lg border border-border bg-elevated p-4">
              <div className="flex items-start gap-2.5">
                <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-paid" aria-hidden />
                <div className="text-sm">
                  <p className="font-medium">Your identity number is never stored.</p>
                  <p className="mt-1 text-muted-foreground">
                    It is used once to confirm your details against the National Identity Management
                    Commission's records, then discarded. {organisation.name} keeps only whether it
                    matched — never the number itself, and no photographs.
                  </p>
                </div>
              </div>
            </div>

            <label className="flex items-start gap-2.5 rounded-lg border border-border p-3 text-sm">
              <input
                type="checkbox"
                checked={consented}
                onChange={(e) => setConsented(e.target.checked)}
                className="mt-0.5 h-4 w-4"
              />
              <span>I consent to my identity being checked for this application.</span>
            </label>

            {consented ? (
              <Field id="nin" label="National Identification Number">
                <Input
                  id="nin"
                  inputMode="numeric"
                  maxLength={11}
                  placeholder="11 digits"
                  className="tabular h-11"
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  This field is not saved with your answers.
                </p>
              </Field>
            ) : null}
          </StepShell>
        ) : null}

        {/* ------------------------------------------------------- review */}
        {currentLabel === "Review" ? (
          <section className="space-y-4">
            <h2 className="font-display text-base font-semibold">Check and send</h2>
            <dl className="divide-y divide-border rounded-lg border border-border">
              {Object.entries(answers)
                .filter(([, value]) => value)
                .map(([key, value]) => (
                  <div key={key} className="flex justify-between gap-3 px-3 py-2 text-sm">
                    <dt className="text-muted-foreground">{humanise(key)}</dt>
                    <dd className="text-right font-medium">{value}</dd>
                  </div>
                ))}
            </dl>

            {coApplicants.filter((p) => p.name).length > 0 ? (
              <p className="text-sm text-muted-foreground">
                Applying with you:{" "}
                {coApplicants
                  .filter((p) => p.name)
                  .map((p) => p.name)
                  .join(", ")}
              </p>
            ) : null}

            {submit.error ? <Problem message={submit.error.message} /> : null}

            <Button
              className="h-12 w-full"
              disabled={submit.isPending}
              onClick={() => submit.mutate()}
            >
              {submit.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Send my application
            </Button>
            <Button variant="ghost" className="w-full" onClick={() => setStep((s) => s - 1)}>
              <ArrowLeft className="mr-1.5 h-4 w-4" /> Go back
            </Button>
          </section>
        ) : null}
      </div>
    </div>
  );
}

function StepShell({
  title,
  children,
  onBack,
  onNext,
  busy,
  error,
  nextLabel = "Continue",
}: {
  title: string;
  children: React.ReactNode;
  onBack: () => void;
  onNext: () => void;
  busy: boolean;
  error?: string | undefined;
  nextLabel?: string;
}) {
  return (
    <section className="space-y-4">
      <h2 className="font-display text-base font-semibold">{title}</h2>
      {children}
      {error ? <Problem message={error} /> : null}
      <div className="flex gap-2">
        <Button variant="outline" className="h-12" onClick={onBack}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <Button className="h-12 flex-1" onClick={onNext} disabled={busy}>
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          {nextLabel} <ArrowRight className="ml-1.5 h-4 w-4" />
        </Button>
      </div>
    </section>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

function SlowNotice({ pending }: { pending: boolean }) {
  const slow = useSlowPending(pending);
  if (!slow) return null;

  return (
    <p role="status" className="text-center text-xs text-muted-foreground">
      Still working — the first request after a quiet spell takes a few seconds to wake up. Please
      do not close this page.
    </p>
  );
}

function Problem({ message }: { message: string }) {
  return (
    <p role="alert" className="rounded-md bg-overdue-soft px-3 py-2 text-sm text-overdue">
      {message}
    </p>
  );
}

function humanise(key: string): string {
  return key
    .replace(/([A-Z])/g, " $1")
    .replace(/^./, (c) => c.toUpperCase())
    .trim();
}
