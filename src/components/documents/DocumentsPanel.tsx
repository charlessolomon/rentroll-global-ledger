import { useState } from "react";
import {
  CheckCircle2,
  Clock,
  FileSignature,
  FileText,
  Printer,
  Sparkles,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { DocumentFillForm, fillIsComplete } from "./DocumentFillForm";
import { SignDialog } from "./SignDialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Pill } from "@/components/kit/Pill";
import { SectionHeading } from "@/components/kit/Layout";
import { Skeleton } from "@/components/ui/skeleton";
import { useCan } from "@/lib/session-context";
import {
  useDocument,
  useDocumentTemplates,
  useDocuments,
  useDraftDocument,
  useExplainClause,
  useRemindSignatory,
  useRequestSignatures,
  useUploadExecutedCopy,
  type DocumentRow,
} from "@/lib/queries";
import { uploadFiles, UploadError } from "@/lib/uploads";
import { useSession } from "@/lib/session-context";
import { formatDate } from "@/lib/portfolio";
import { describeApiError } from "@/lib/form-errors";

/**
 * DOCUMENTS ON A RECORD.
 *
 * The one rule this panel exists to express, visibly:
 *
 *   E-SIGNABLE documents get "Send for signature".
 *   WET INK ONLY documents get "Print for physical signing" and an upload slot.
 *
 * They are not the same control in two states — the wet-ink path is a complete
 * workflow of its own, ending in a scanned executed copy on the record, and
 * uploading that scan is what marks the document signed. Which of the two a
 * document gets was decided by the jurisdiction when it was drafted and pinned
 * onto the row; nothing on this screen can change it.
 */
export function DocumentsPanel({
  tenancyId,
  propertyId,
  applicationId,
  jurisdictionCode,
  /** Offered as signatories when a signature is requested. */
  suggestedSigners = [],
}: {
  tenancyId?: string;
  propertyId?: string;
  applicationId?: string;
  jurisdictionCode?: string | undefined;
  suggestedSigners?: Array<{
    name: string;
    email?: string | null | undefined;
    partyId?: string | undefined;
  }>;
}) {
  const canView = useCan("document.view");
  const canSend = useCan("document.send");

  const filter = {
    ...(tenancyId ? { tenancyId } : {}),
    ...(propertyId ? { propertyId } : {}),
    ...(applicationId ? { applicationId } : {}),
  };

  const { data, isLoading } = useDocuments(filter);
  const [drafting, setDrafting] = useState(false);
  const [openDocumentId, setOpenDocumentId] = useState<string | null>(null);

  if (!canView) return null;

  const documents = data?.documents ?? [];

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
      <SectionHeading
        title="Documents"
        description="Drafted from a template, edited, then signed the way this jurisdiction permits."
        action={
          canSend ? (
            <Button variant="outline" size="sm" onClick={() => setDrafting(true)}>
              <FileText className="mr-1.5 h-3.5 w-3.5" aria-hidden />
              Draft from template
            </Button>
          ) : null
        }
      />

      {isLoading ? (
        <Skeleton className="h-20 w-full rounded-lg" />
      ) : documents.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No documents yet. Draft the agreement from a template — the tenant, the property, the rent
          and its cycle are filled in for you.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {documents.map((document) => (
            <DocumentRowItem
              key={document.id}
              document={document}
              onOpen={() => setOpenDocumentId(document.id)}
            />
          ))}
        </ul>
      )}

      {drafting ? (
        <DraftDialog
          open={drafting}
          onOpenChange={setDrafting}
          jurisdictionCode={jurisdictionCode}
          subject={filter}
        />
      ) : null}

      {openDocumentId ? (
        <DocumentDialog
          documentId={openDocumentId}
          onClose={() => setOpenDocumentId(null)}
          suggestedSigners={suggestedSigners}
        />
      ) : null}
    </section>
  );
}

function DocumentRowItem({ document, onOpen }: { document: DocumentRow; onOpen: () => void }) {
  return (
    <li className="flex items-start justify-between gap-3 py-3">
      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={onOpen}
          className="focus-ringed truncate text-left text-sm font-medium hover:underline"
        >
          {document.title}
        </button>

        <div className="mt-1 flex flex-wrap items-center gap-2">
          {/* The label is the whole point: an agent must be able to tell at a
              glance which path this document is on. */}
          {document.eSignable ? (
            <Pill tone="info">E-signable</Pill>
          ) : (
            <Pill tone="muted">Wet ink only</Pill>
          )}

          {document.signedAt ? (
            <Pill tone="paid">
              <CheckCircle2 className="h-3 w-3" aria-hidden />
              Executed {formatDate(document.signedAt.slice(0, 10))}
            </Pill>
          ) : document.signatures.length > 0 ? (
            <Pill tone="due">
              <Clock className="h-3 w-3" aria-hidden />
              {document.signedCount} of {document.signatures.length} signed
            </Pill>
          ) : (
            <Pill tone="muted">Draft</Pill>
          )}
        </div>
      </div>

      <span className="shrink-0 text-xs text-muted-foreground">
        {formatDate(document.createdAt.slice(0, 10))}
      </span>
    </li>
  );
}

/**
 * Drafting: choose a template, then fill in its blanks.
 *
 * Two steps rather than one, because the blanks only exist once a template is
 * chosen — and because a template's own description is what tells an agent
 * whether it is the right one. Collapsing both into a single screen would show
 * an empty form beside a dropdown nobody has used yet.
 *
 * The signing path is stated before anything is filled in. A Lagos tenancy
 * agreement is wet-ink only, and finding that out after typing an inventory is
 * a wasted ten minutes.
 */
function DraftDialog({
  open,
  onOpenChange,
  jurisdictionCode,
  subject,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  jurisdictionCode?: string | undefined;
  subject: { tenancyId?: string; propertyId?: string; applicationId?: string };
}) {
  const { data, isLoading } = useDocumentTemplates(
    jurisdictionCode ? { jurisdiction: jurisdictionCode } : undefined,
  );
  const draft = useDraftDocument();

  const [templateId, setTemplateId] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});

  const templates = data?.templates ?? [];
  const chosen = templates.find((template) => template.id === templateId);
  const fields = chosen?.fields ?? [];
  const complete = fillIsComplete(fields, values);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Draft from a template</DialogTitle>
          <DialogDescription>
            The parties, the property, the term and the rent with its cycle come from this record.
            Anything only you know is asked for below.
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <Skeleton className="h-24 w-full rounded-lg" />
        ) : templates.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No templates for this jurisdiction yet. An administrator can add one under Settings.
          </p>
        ) : (
          <div className="space-y-5">
            <div className="space-y-1.5">
              <Label htmlFor="template">Template</Label>
              <Select
                value={templateId}
                onValueChange={(next) => {
                  setTemplateId(next);
                  // Answers belong to the template they were typed against.
                  // Carrying them across to a different one would silently mix
                  // a Texas lease's fields into a Lagos agreement.
                  setValues({});
                }}
              >
                <SelectTrigger id="template">
                  <SelectValue placeholder="Choose a template" />
                </SelectTrigger>
                <SelectContent>
                  {templates.map((template) => (
                    <SelectItem key={template.id} value={template.id}>
                      {template.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {chosen?.description ? (
                <p className="text-xs text-muted-foreground">{chosen.description}</p>
              ) : null}
            </div>

            {chosen ? (
              <>
                <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
                  {chosen.eSignable
                    ? "This document type may be signed electronically in this jurisdiction."
                    : "This document type must be signed on paper in this jurisdiction. You will get a print view and a slot for the scanned executed copy — not an e-signature button."}
                  {chosen.initialBlocks.length > 0
                    ? ` ${chosen.initialBlocks.length} clause${chosen.initialBlocks.length === 1 ? "" : "s"} will need separate initials from each party.`
                    : ""}
                </p>

                {fields.length > 0 ? (
                  <div className="border-t border-border pt-4">
                    <h3 className="mb-3 font-display text-sm font-semibold">Fill in</h3>
                    <DocumentFillForm fields={fields} values={values} onChange={setValues} />
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!templateId || !complete || draft.isPending}
            onClick={() =>
              draft.mutate(
                { templateId, fieldValues: values, ...subject },
                {
                  onSuccess: () => {
                    onOpenChange(false);
                    setTemplateId("");
                    setValues({});
                    toast.success("Drafted. Read it through before sending.");
                  },
                  onError: (error) => toast.error(describeApiError(error)),
                },
              )
            }
          >
            {draft.isPending ? "Drafting…" : "Draft"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The document itself: read it, explain a clause, and sign it the permitted way.
 *
 * "Explain this clause" works on a selection inside the body. It is available
 * to tenants too, which is why it lives on the document rather than on a staff
 * screen — the person who most needs a forfeiture clause in plain English is
 * the one it applies to.
 */
function DocumentDialog({
  documentId,
  onClose,
  suggestedSigners,
}: {
  documentId: string;
  onClose: () => void;
  suggestedSigners: Array<{
    name: string;
    email?: string | null | undefined;
    partyId?: string | undefined;
  }>;
}) {
  const { session } = useSession();
  const canSend = useCan("document.send");
  const { data, isLoading } = useDocument(documentId);
  const requestSignatures = useRequestSignatures();
  const [signing, setSigning] = useState(false);

  const remind = useRemindSignatory();
  const uploadExecuted = useUploadExecutedCopy();
  const explain = useExplainClause();

  const [selection, setSelection] = useState("");
  const [uploading, setUploading] = useState(false);

  const document = data?.document;

  /**
   * The caller's own outstanding signature slot, if they have one.
   *
   * Matched by `viewerSignatureId` resolved server-side rather than by name:
   * two signatories called A. Okonkwo on one agreement is unusual but possible,
   * and signing the wrong slot is not a mistake that can be undone.
   */
  const mySignature = document?.signatures.find(
    (signature) => signature.id === document.viewerSignatureId && signature.signedAt === null,
  );

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{document?.title ?? "Document"}</DialogTitle>
          <DialogDescription>
            {document
              ? document.eSignable
                ? "This document type may be signed electronically here."
                : "This document type must be signed on paper here."
              : ""}
          </DialogDescription>
        </DialogHeader>

        {isLoading || !document ? (
          <Skeleton className="h-64 w-full rounded-lg" />
        ) : (
          <div className="space-y-5">
            <article
              className="max-h-80 overflow-y-auto whitespace-pre-wrap rounded-lg border border-border bg-surface p-4 text-sm leading-relaxed"
              onMouseUp={() => {
                const text = window.getSelection()?.toString().trim() ?? "";
                // Ten characters is the API's own floor. Below it, a "clause"
                // is a word, and explaining a word is not the feature.
                if (text.length >= 10) setSelection(text);
              }}
            >
              {document.renderedBody ?? "This document has no body on file."}
            </article>

            {selection ? (
              <div className="rounded-lg border border-border bg-card p-4">
                <p className="text-xs text-muted-foreground">Selected clause</p>
                <p className="mt-1 line-clamp-3 text-sm italic">{selection}</p>

                <Button
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  disabled={explain.isPending}
                  onClick={() => explain.mutate({ clause: selection, documentId })}
                >
                  <Sparkles className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                  {explain.isPending ? "Explaining…" : "Explain this clause"}
                </Button>

                {explain.data ? (
                  <div className="mt-3 rounded-md bg-muted px-3 py-2.5">
                    <div className="mb-1 flex items-center gap-1.5">
                      <Pill tone="info">
                        <Sparkles className="h-3 w-3" aria-hidden />
                        AI-drafted
                      </Pill>
                    </div>
                    <p className="whitespace-pre-wrap text-sm leading-relaxed">
                      {explain.data.output}
                    </p>
                  </div>
                ) : null}

                {explain.error ? (
                  <p className="mt-2 text-sm text-muted-foreground">
                    {explain.error.code === "forbidden"
                      ? "This AI feature is switched off for your organisation."
                      : explain.error.message}
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Select any clause above to have it explained in plain English.
              </p>
            )}

            {/* SIGNATURE STATUS: who signed, who has not, reminders sent. */}
            {document.signatures.length > 0 ? (
              <div>
                <h4 className="mb-2 text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                  Signatures
                </h4>
                <ul className="divide-y divide-border">
                  {document.signatures.map((signature) => (
                    <li
                      key={signature.id}
                      className="flex items-center justify-between gap-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm">{signature.signerName}</span>
                          {/* The adopted initials, shown beside the name. On a
                              document with initialled clauses the two together
                              are what evidences agreement. */}
                          {signature.initials ? (
                            <span className="tabular shrink-0 rounded border border-border px-1.5 py-0.5 font-display text-xs font-semibold">
                              {signature.initials}
                            </span>
                          ) : null}
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {signature.signerRole ?? signature.signerEmail ?? "No email on file"}
                          {signature.initialled.length > 0
                            ? ` · ${signature.initialled.length} clause${signature.initialled.length === 1 ? "" : "s"} initialled`
                            : ""}
                          {signature.reminderCount > 0
                            ? ` · ${signature.reminderCount} reminder${signature.reminderCount === 1 ? "" : "s"} sent`
                            : ""}
                        </div>
                      </div>

                      {signature.signedAt ? (
                        <Pill tone="paid">
                          Signed {formatDate(signature.signedAt.slice(0, 10))}
                        </Pill>
                      ) : mySignature?.id === signature.id ? (
                        // Their own outstanding slot. Signing is the action
                        // they came here for, so it leads rather than sitting
                        // below the reminder controls meant for somebody else.
                        <Button size="sm" onClick={() => setSigning(true)}>
                          <FileSignature className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                          Sign
                        </Button>
                      ) : canSend ? (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={remind.isPending}
                          onClick={() =>
                            remind.mutate(
                              { documentId, signatureId: signature.id },
                              {
                                onSuccess: () => toast.success("Reminder queued."),
                                onError: (error) => toast.error(describeApiError(error)),
                              },
                            )
                          }
                        >
                          Remind
                        </Button>
                      ) : (
                        <Pill tone="due">Waiting</Pill>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {/* A signature is bound to a SHA-256 of the body it covered. If
                this is ever false the text moved after somebody signed, and
                saying so is the only honest thing to do — the alternative is
                presenting a signature as covering wording nobody agreed to. */}
            {document.signaturesIntact === false ? (
              <div className="rounded-lg border border-overdue/40 bg-overdue-soft p-4">
                <p className="text-sm font-medium text-overdue">
                  This document has changed since it was signed.
                </p>
                <p className="mt-1 text-xs">
                  At least one signature covers wording that is no longer what this document says.
                  Do not rely on it — draft a fresh version and have it signed again.
                </p>
              </div>
            ) : null}

            {/* THE FORK. Two complete paths, never one disabled button. */}
            {canSend && !document.signedAt ? (
              document.eSignable ? (
                document.signatures.length === 0 ? (
                  <Button
                    disabled={requestSignatures.isPending || suggestedSigners.length === 0}
                    onClick={() =>
                      requestSignatures.mutate(
                        {
                          documentId,
                          signers: suggestedSigners.map((signer) => ({
                            name: signer.name,
                            ...(signer.email ? { email: signer.email } : {}),
                            ...(signer.partyId ? { partyId: signer.partyId } : {}),
                          })),
                        },
                        {
                          onSuccess: (result) =>
                            toast.success(
                              `Sent to ${result.requested} signator${result.requested === 1 ? "y" : "ies"}.`,
                            ),
                          onError: (error) => toast.error(describeApiError(error)),
                        },
                      )
                    }
                  >
                    <FileSignature className="mr-1.5 h-4 w-4" aria-hidden />
                    {requestSignatures.isPending ? "Sending…" : "Send for signature"}
                  </Button>
                ) : null
              ) : (
                <div className="space-y-3 rounded-lg border border-border bg-surface p-4">
                  <p className="text-sm">
                    E-signature is not permitted for this document type here. Print it, have it
                    signed, then upload the scan — that scan is what marks it executed.
                  </p>

                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" onClick={() => window.print()}>
                      <Printer className="mr-1.5 h-4 w-4" aria-hidden />
                      Print for physical signing
                    </Button>

                    <label className="inline-flex">
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,application/pdf"
                        className="sr-only"
                        disabled={uploading}
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          const organisationId = session?.organisationId;
                          if (!file || !organisationId) return;

                          setUploading(true);
                          void uploadFiles(organisationId, "document", [file])
                            .then((paths) => {
                              const path = paths[0];
                              if (!path) throw new UploadError("Nothing was stored.");
                              uploadExecuted.mutate(
                                { documentId, storagePath: path },
                                {
                                  onSuccess: () =>
                                    toast.success("Executed copy on file. Document marked signed."),
                                  onError: (error) => toast.error(describeApiError(error)),
                                },
                              );
                            })
                            .catch((cause: unknown) =>
                              toast.error(
                                cause instanceof UploadError
                                  ? cause.message
                                  : "The scan could not be uploaded.",
                              ),
                            )
                            .finally(() => setUploading(false));
                        }}
                      />
                      <span className="focus-ringed inline-flex h-9 cursor-pointer items-center rounded-md border border-input px-4 text-sm font-medium shadow-sm transition-colors hover:bg-accent">
                        <Upload className="mr-1.5 h-4 w-4" aria-hidden />
                        {uploading ? "Uploading…" : "Upload the executed copy"}
                      </span>
                    </label>
                  </div>
                </div>
              )
            ) : null}

            {document.executedCopyStoragePath ? (
              <p className="text-xs text-muted-foreground">
                A scanned executed copy is on file for this document.
              </p>
            ) : null}
          </div>
        )}
      </DialogContent>

      {/* Signing is its own dialog rather than a section of this one: it is a
          deliberate, three-step act — adopt, initial each clause, sign — and
          burying it inside a scrolling document viewer invites it being done
          without the document having been read. */}
      {document && mySignature ? (
        <SignDialog
          document={document}
          signature={mySignature}
          open={signing}
          onOpenChange={setSigning}
        />
      ) : null}
    </Dialog>
  );
}
