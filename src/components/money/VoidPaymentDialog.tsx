import { useState } from "react";
import { Ban, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useCan } from "@/lib/session-context";
import { useVoidPayment, type Money } from "@/lib/queries";
import { ApiError } from "@/lib/api-client";
import { describeApiError } from "@/lib/form-errors";
import { formatDecimal } from "@/lib/money";

/**
 * VOIDING A PAYMENT.
 *
 * The capability existed everywhere except where a person could reach it. The
 * endpoint, the permission, the step-up rule, the database trigger that
 * recomputes every touched charge, the receipt's own "this receipt has been
 * voided" branch and even the client mutation were all written and none of them
 * had a caller. Two screens meanwhile printed "Cash received, not voided" —
 * copy that only means anything if voiding is a thing the product does — and
 * the payments list they pointed at was inert text with no control on it at
 * all. A finance lead, the one role the product documents as holding this
 * right, could not find it anywhere.
 *
 * A VOID IS NOT A DELETE, and the dialog says so. The payment row stays, its
 * allocations stay, the receipt stays and is stamped void. What changes is that
 * the money stops counting: charges the payment had settled reopen, and a
 * tenant who was shown as paid is shown as owing again. That is a consequential
 * thing to do to somebody's account, which is why the reason is required rather
 * than optional — it is the only record of WHY the ledger moved, and it is what
 * the tenant is owed when they ask.
 *
 * REFUSALS ARE TOLD APART. `forbidden` means this role may not void and no
 * amount of retrying helps — an agent records payments and deliberately cannot
 * unrecord them. `mfa_required` means the role is right but the session has not
 * proved a second factor, which is a different sentence and a different remedy.
 * Collapsing the two would tell a finance manager their role cannot do the
 * thing their role exists to do.
 */
export function VoidPaymentDialog({
  paymentId,
  reference,
  amount,
  voided,
}: {
  paymentId: string;
  reference: string;
  amount: Money;
  voided: boolean;
}) {
  const canVoid = useCan("payment.void");
  const voidPayment = useVoidPayment();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");

  // Nothing is rendered for a role without the right — not a disabled button,
  // which only advertises a capability the person cannot use — and nothing for
  // a payment that is already void, which the server would refuse anyway.
  if (!canVoid || voided) return null;

  // Mirrors the server's own bound, so the refusal happens under the field that
  // caused it rather than as a toast after a round trip.
  const trimmed = reason.trim();
  const tooShort = trimmed.length > 0 && trimmed.length < 3;
  const submittable = trimmed.length >= 3 && trimmed.length <= 500;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!submittable) return;

    try {
      await voidPayment.mutateAsync({ paymentId, reason: trimmed });
      toast.success(`Payment ${reference} voided`, {
        description:
          "The charges it had settled are outstanding again, and its receipt is now marked void.",
      });
      setOpen(false);
      setReason("");
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "mfa_required") {
        toast.error("A second factor is needed", {
          description: cause.message,
          duration: 10_000,
        });
        return;
      }
      toast.error("The payment was not voided", { description: describeApiError(cause) });
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setReason("");
          voidPayment.reset();
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="h-8 shrink-0 px-2 text-xs text-muted-foreground hover:text-destructive"
        >
          <Ban className="mr-1 h-3.5 w-3.5" aria-hidden />
          Void
        </Button>
      </DialogTrigger>

      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Void payment {reference}?</DialogTitle>
            <DialogDescription>
              {formatDecimal(amount.amount, amount.currency)} stops counting as received. The
              charges this payment settled become outstanding again and its receipt is stamped void.
              Nothing is deleted — the payment, its allocations and this reason stay on the record.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 py-4">
            <Label htmlFor="void-reason">Why is it being voided?</Label>
            <Textarea
              id="void-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Bank reversed the transfer; recorded against the wrong tenancy; duplicate entry"
              maxLength={500}
              rows={3}
              required
              aria-describedby="void-reason-help"
              autoFocus
            />
            <p id="void-reason-help" className="text-xs text-muted-foreground">
              {tooShort
                ? "Give at least a few words — this is the only record of why the balance moved."
                : "Shown on the audit trail, and to anyone who asks why their balance changed."}
            </p>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
              disabled={voidPayment.isPending}
            >
              Keep it
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={!submittable || voidPayment.isPending}
            >
              {voidPayment.isPending ? (
                <>
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />
                  Voiding…
                </>
              ) : (
                "Void this payment"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
