import { useEffect, useRef, useState, type ReactNode } from "react";
import { Copy, RefreshCw, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Pill } from "@/components/kit/Pill";
import { QueryError } from "@/components/kit/QueryState";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api-client";
import { cn } from "@/lib/utils";

/**
 * THE ONE PLACE AN AI OUTPUT IS SHOWN.
 *
 * Every AI feature in the product renders through this component, and that is
 * how four rules stay true without each screen having to remember them:
 *
 *   LABELLED. The "AI-drafted" mark is part of the frame, not something a
 *   screen opts into. There is no prop to turn it off.
 *
 *   EDITABLE BEFORE SENDING. The output lands in a textarea, not a paragraph.
 *   Nothing generated here leaves the product without a person having had the
 *   chance to change it.
 *
 *   EDITING IS TRACKED. The original is kept in a ref and compared on send, so
 *   the draft log records whether a human changed it — which is the evidence
 *   that a person, not a model, decided what went out.
 *
 *   REGENERATE IS ALWAYS THERE. An agent who does not like a draft needs a
 *   second one more than they need an explanation.
 *
 * A feature that is switched off for the organisation comes back as a 403 from
 * the API. That is shown as the setting speaking, not as a failure, because it
 * is not one.
 */

export interface AiDraftProps {
  title: string;
  description?: string;
  /** The generated text. Undefined before the first generation. */
  output: string | undefined;
  isPending: boolean;
  error: ApiError | Error | null;
  onGenerate: () => void;
  /** Absent for read-only outputs like the application summary. */
  onSend?: ((text: string, edited: boolean) => void) | undefined;
  sendLabel?: string | undefined;
  isSending?: boolean | undefined;
  /** Rendered under the text and never omitted — the summary's standing line. */
  disclaimer?: string | undefined;
  /** Controls above the text: tone, language, channel. */
  controls?: ReactNode | undefined;
  /** Extra fields the feature returned, shown beside the text. */
  meta?: ReactNode | undefined;
  rows?: number | undefined;
  className?: string | undefined;
  generateLabel?: string | undefined;
}

export function AiDraft({
  title,
  description,
  output,
  isPending,
  error,
  onGenerate,
  onSend,
  sendLabel = "Send",
  isSending = false,
  disclaimer,
  controls,
  meta,
  rows = 10,
  className,
  generateLabel = "Draft with AI",
}: AiDraftProps) {
  const [text, setText] = useState("");

  // The text as generated, held so "edited" is a fact rather than a guess. A
  // ref rather than state: it must not cause a render, and it must not be
  // stale when the send handler reads it.
  const original = useRef("");

  useEffect(() => {
    if (output === undefined) return;
    setText(output);
    original.current = output;
  }, [output]);

  const edited = text.trim() !== original.current.trim();

  // A feature switched off is a decision, not a fault. Everything else is a
  // real failure and keeps the standard error presentation.
  const switchedOff = error instanceof ApiError && error.code === "forbidden";

  return (
    <section
      className={cn("rounded-xl border border-border bg-card p-5 shadow-plate", className)}
      aria-label={title}
    >
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-base font-semibold">{title}</h2>
            <Pill tone="info">
              <Sparkles className="h-3 w-3" aria-hidden />
              AI-drafted
            </Pill>
          </div>
          {description ? (
            <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
          ) : null}
        </div>

        <Button
          variant={output === undefined ? "default" : "outline"}
          size="sm"
          onClick={onGenerate}
          disabled={isPending}
        >
          <RefreshCw
            className={cn("mr-1.5 h-3.5 w-3.5", isPending && "animate-spin")}
            aria-hidden
          />
          {output === undefined ? generateLabel : "Regenerate"}
        </Button>
      </div>

      {controls ? <div className="mb-3">{controls}</div> : null}

      {switchedOff ? (
        <div className="rounded-lg border border-dashed border-border bg-surface px-4 py-6 text-center">
          <p className="text-sm font-medium">This AI feature is switched off</p>
          <p className="mt-1 text-xs text-muted-foreground">
            An administrator can turn it back on under Settings → AI. Everything else on this screen
            works without it.
          </p>
        </div>
      ) : error ? (
        <QueryError error={error} onRetry={onGenerate} />
      ) : isPending && output === undefined ? (
        <div className="space-y-2" aria-busy="true">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      ) : output === undefined ? (
        <p className="text-sm text-muted-foreground">
          Nothing drafted yet. {generateLabel} to see a first version — you can edit every word of
          it before it goes anywhere.
        </p>
      ) : (
        <>
          {meta ? <div className="mb-3">{meta}</div> : null}

          <Textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={rows}
            className="resize-y font-sans text-sm leading-relaxed"
            aria-label={`${title} — editable draft`}
          />

          {disclaimer ? (
            <p className="mt-2 border-l-2 border-border pl-3 text-xs italic text-muted-foreground">
              {disclaimer}
            </p>
          ) : null}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {onSend ? (
              <Button
                size="sm"
                onClick={() => onSend(text, edited)}
                disabled={isSending || text.trim().length === 0}
              >
                {isSending ? "Sending…" : sendLabel}
              </Button>
            ) : null}

            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void navigator.clipboard
                  .writeText(text)
                  .then(() => toast.success("Copied"))
                  .catch(() =>
                    toast.error("Could not copy. Select the text and copy it manually."),
                  );
              }}
            >
              <Copy className="mr-1.5 h-3.5 w-3.5" aria-hidden />
              Copy
            </Button>

            {/* Stated plainly rather than hidden in the log, so the person
                sending knows what is about to be recorded about them. */}
            <span className="text-xs text-muted-foreground">
              {edited ? "Edited — this will be recorded as edited" : "Unedited as drafted"}
            </span>
          </div>
        </>
      )}
    </section>
  );
}
