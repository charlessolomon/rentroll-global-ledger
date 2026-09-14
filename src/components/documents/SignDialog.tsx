import { useRef, useState } from "react";
import { Check, PenLine, Type } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Pill } from "@/components/kit/Pill";
import { useInitialBlock, useSignDocument } from "@/lib/queries";
import type { DocumentDetail, DocumentSignature } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { describeApiError } from "@/lib/form-errors";

/**
 * SIGNING, WITH INITIALS.
 *
 * The flow is three steps and the order is the point:
 *
 *   1. ADOPT — they choose how their name and initials will appear, and consent
 *      to transact electronically. Consent is a separate act from assent to the
 *      document, and it is the first thing a challenged signature is attacked
 *      on, so it is recorded with its own timestamp and wording version.
 *
 *   2. INITIAL — each marked clause, one at a time, each with its own
 *      timestamp. A single "initial everything" button would record the same
 *      row and evidence nothing: the whole value of initials is that they say
 *      "I read THIS clause", and a bulk action makes that untrue.
 *
 *   3. SIGN — only once every clause carries their initials. The server
 *      refuses otherwise and names what is outstanding.
 *
 * DEFAULT INITIALS ARE DERIVED, NOT DEMANDED. Most people type their full name
 * and then stall at an empty initials box; deriving "AO" from "Ada Okonkwo" and
 * leaving it editable removes that stall without deciding for them.
 *
 * A TYPED NAME IS THE SIGNATURE. It is shown in the same face as the rest of
 * the product rather than a script font — dressing typed text up to look
 * handwritten would misrepresent what actually happened.
 */

const CONSENT_VERSION = "esign-v1";

/** "Ada Okonkwo" -> "AO". Empty for an empty name, which the caller guards. */
function deriveInitials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0] ?? "")
    .join("")
    .toUpperCase()
    .slice(0, 4);
}

export function SignDialog({
  document,
  signature,
  open,
  onOpenChange,
}: {
  document: DocumentDetail;
  /** The caller's own slot. Signing anyone else's is refused by the server. */
  signature: DocumentSignature;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const initialBlock = useInitialBlock();
  const sign = useSignDocument();

  const [typedName, setTypedName] = useState(signature.signerName);
  // Tracked so deriving stops the moment they edit the initials themselves.
  const initialsEdited = useRef(false);
  const [initials, setInitials] = useState(() => deriveInitials(signature.signerName));
  const [consented, setConsented] = useState(false);

  const blocks = document.initialBlocks ?? [];
  const done = new Set((signature.initialled ?? []).map((entry) => entry.key));
  const outstanding = blocks.filter((block) => !done.has(block.key));

  const adopted = typedName.trim().length >= 2 && initials.trim().length >= 1 && consented;
  const ready = adopted && outstanding.length === 0;

  const applyInitial = (blockKey: string) => {
    initialBlock.mutate(
      { documentId: document.id, signatureId: signature.id, blockKey },
      { onError: (error) => toast.error(describeApiError(error)) },
    );
  };

  const submit = () => {
    sign.mutate(
      {
        documentId: document.id,
        signatureId: signature.id,
        typedName: typedName.trim(),
        initials: initials.trim(),
        method: "typed",
        consentTextVersion: CONSENT_VERSION,
      },
      {
        onSuccess: (result) => {
          toast.success(
            result.documentComplete
              ? "Signed. Everyone has now signed this document."
              : "Signed. We will let you know when the others have.",
          );
          onOpenChange(false);
        },
        onError: (error) => toast.error(describeApiError(error)),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Sign {document.title}</DialogTitle>
          <DialogDescription>
            Read the document first. Your initials and signature are recorded with the exact wording
            you are agreeing to.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6">
          {/* STEP 1 — adopt */}
          <section className="space-y-3">
            <h3 className="font-display text-sm font-semibold">1. How you will sign</h3>

            <div className="grid gap-3 sm:grid-cols-[1fr_7rem]">
              <div className="space-y-1.5">
                <Label htmlFor="sign-name">Full name</Label>
                <Input
                  id="sign-name"
                  value={typedName}
                  onChange={(event) => {
                    setTypedName(event.target.value);
                    if (!initialsEdited.current) {
                      setInitials(deriveInitials(event.target.value));
                    }
                  }}
                  maxLength={200}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="sign-initials">Initials</Label>
                <Input
                  id="sign-initials"
                  value={initials}
                  onChange={(event) => {
                    initialsEdited.current = true;
                    setInitials(event.target.value.toUpperCase().slice(0, 4));
                  }}
                  className="text-center font-display text-lg font-semibold tracking-[0.1em]"
                  maxLength={4}
                />
              </div>
            </div>

            <div className="rounded-lg border border-border bg-surface p-3">
              <div className="flex items-start gap-2.5">
                <Checkbox
                  id="sign-consent"
                  checked={consented}
                  onCheckedChange={(checked) => setConsented(checked === true)}
                  className="mt-0.5"
                />
                <Label htmlFor="sign-consent" className="font-normal leading-relaxed">
                  I agree to sign this document electronically, and I accept that my typed name and
                  initials have the same effect as signing on paper.
                </Label>
              </div>
            </div>
          </section>

          {/* STEP 2 — initial each clause */}
          {blocks.length > 0 ? (
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <h3 className="font-display text-sm font-semibold">
                  2. Initial each of these clauses
                </h3>
                <span className="text-xs text-muted-foreground">
                  {blocks.length - outstanding.length} of {blocks.length}
                </span>
              </div>

              <p className="text-xs text-muted-foreground">
                Initialling a clause records that you read that clause specifically. Each is stored
                with its own time.
              </p>

              <ul className="space-y-2">
                {blocks.map((block) => {
                  const isDone = done.has(block.key);

                  return (
                    <li
                      key={block.key}
                      className={cn(
                        "flex items-start justify-between gap-3 rounded-lg border p-3 transition-colors",
                        isDone ? "border-paid/40 bg-paid-soft" : "border-border bg-card",
                      )}
                    >
                      <div className="min-w-0">
                        <span className="block text-sm font-medium">{block.label}</span>
                        {block.help ? (
                          <span className="mt-0.5 block text-xs text-muted-foreground">
                            {block.help}
                          </span>
                        ) : null}
                      </div>

                      {isDone ? (
                        <span
                          className="tabular flex h-9 w-14 shrink-0 items-center justify-center rounded-md border border-paid/40 font-display text-sm font-semibold text-paid"
                          aria-label={`Initialled ${block.label}`}
                        >
                          {signature.initials ?? initials}
                        </span>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-9 w-14 shrink-0"
                          disabled={!adopted || initialBlock.isPending}
                          onClick={() => applyInitial(block.key)}
                        >
                          {initials || "—"}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>

              {!adopted ? (
                <p className="text-xs text-muted-foreground">
                  Enter your name and initials above, and agree to sign electronically, before
                  initialling.
                </p>
              ) : null}
            </section>
          ) : null}

          {/* STEP 3 — sign */}
          <section className="space-y-3 border-t border-border pt-4">
            <h3 className="font-display text-sm font-semibold">
              {blocks.length > 0 ? "3." : "2."} Sign
            </h3>

            <div className="rounded-lg border border-border bg-card p-4">
              <span className="text-xs uppercase tracking-[0.14em] text-muted-foreground">
                Signature
              </span>
              {/* Deliberately the product's own face, not a script font. */}
              <p className="mt-1 font-display text-xl font-semibold">
                {typedName.trim() || "Your name"}
              </p>
              <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                <Type className="h-3 w-3" aria-hidden />
                Typed signature
              </p>
            </div>

            {outstanding.length > 0 ? (
              <Pill tone="due">
                {outstanding.length} clause{outstanding.length === 1 ? "" : "s"} still to initial
              </Pill>
            ) : null}
          </section>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!ready || sign.isPending}>
            {sign.isPending ? (
              "Signing…"
            ) : (
              <>
                <PenLine className="mr-1.5 h-4 w-4" aria-hidden />
                Sign document
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The signature block shown on a document once people have signed.
 *
 * Shows initials alongside each name, because on a document with initialled
 * clauses the two together are what evidences agreement — the signature says
 * they agreed to the document, the initials say which clauses they specifically
 * acknowledged.
 */
export function SignatureBlock({ signatures }: { signatures: DocumentSignature[] }) {
  if (signatures.length === 0) return null;

  return (
    <ul className="divide-y divide-border">
      {signatures.map((entry) => (
        <li key={entry.id} className="flex items-center justify-between gap-3 py-3">
          <div className="min-w-0">
            <span className="block truncate text-sm font-medium">{entry.signerName}</span>
            <span className="block text-xs text-muted-foreground">
              {entry.signerRole ?? "Signatory"}
              {entry.signedAt
                ? ` · signed ${new Date(entry.signedAt).toLocaleDateString("en-GB")}`
                : " · not yet signed"}
              {entry.initialled.length > 0
                ? ` · ${entry.initialled.length} clause${entry.initialled.length === 1 ? "" : "s"} initialled`
                : ""}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {entry.initials ? (
              <span className="tabular rounded-md border border-border px-2 py-1 font-display text-sm font-semibold">
                {entry.initials}
              </span>
            ) : null}
            {entry.signedAt ? (
              <Pill tone="paid">
                <Check className="h-3 w-3" aria-hidden />
                Signed
              </Pill>
            ) : (
              <Pill tone="due">Awaiting</Pill>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
