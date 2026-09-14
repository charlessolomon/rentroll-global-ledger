import { useState } from "react";
import { Plus, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SectionHeading } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { useCan } from "@/lib/session-context";
import { useAddOwnership, useEndOwnership, useParties, type OwnerRow } from "@/lib/queries";
import { describeApiError } from "@/lib/form-errors";

/**
 * OWNERSHIP, WITH SHARES.
 *
 * CO-OWNERSHIP MUST WORK — several people on one building, each with a
 * percentage, summing to no more than 100% at any instant. So this is not a
 * single "owner" field: it is a list, with the unallocated remainder stated
 * plainly, because the most common data error here is a property that is 140%
 * owned and nobody noticing until a statement is wrong.
 *
 * Ending an ownership sets a date rather than deleting the row. A statement
 * issued last year was issued to whoever owned it then, and removing the link
 * would orphan that history.
 */
export function OwnersPanel({ propertyId, owners }: { propertyId: string; owners: OwnerRow[] }) {
  const canEdit = useCan("property.edit");
  const { data: partyData } = useParties("owner");
  const addOwnership = useAddOwnership();
  const endOwnership = useEndOwnership();

  const [adding, setAdding] = useState(false);
  const [partyId, setPartyId] = useState("");
  const [share, setShare] = useState("");
  const [fromDate, setFromDate] = useState(() => new Date().toISOString().slice(0, 10));

  const held = owners.reduce((total, owner) => total + Number(owner.sharePercent), 0);
  const available = Math.max(0, 100 - held);

  // Anyone already on this property is not offered again — a second row for
  // the same person is two shares to reconcile rather than one to edit.
  const existingPartyIds = new Set(owners.map((owner) => owner.partyId));
  const candidates = (partyData?.parties ?? []).filter((party) => !existingPartyIds.has(party.id));

  const submit = () => {
    const percent = Number(share);
    if (!partyId || !Number.isFinite(percent) || percent <= 0) return;

    addOwnership.mutate(
      { propertyId, partyId, sharePercent: percent, fromDate },
      {
        onSuccess: () => {
          toast.success("Ownership recorded.");
          setAdding(false);
          setPartyId("");
          setShare("");
        },
        onError: (error) => toast.error(describeApiError(error)),
      },
    );
  };

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
      <SectionHeading
        title="Owners"
        description="Ownership shares on record"
        action={
          canEdit && !adding && available > 0 ? (
            <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
              <Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
              Add
            </Button>
          ) : null
        }
      />

      {owners.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No ownership recorded. Without an owner this property produces no statements.
        </p>
      ) : (
        <ul className="space-y-3">
          {owners.map((owner) => (
            <li key={owner.id} className="flex items-center justify-between gap-3 text-sm">
              <span className="flex min-w-0 items-center gap-2">
                <Users className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate">{owner.name}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <span className="tabular font-medium">{Number(owner.sharePercent)}%</span>
                {canEdit ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    disabled={endOwnership.isPending}
                    onClick={() =>
                      endOwnership.mutate(
                        { ownershipId: owner.id, toDate: new Date().toISOString().slice(0, 10) },
                        {
                          onSuccess: () => toast.success("Ownership ended today."),
                          onError: (error) => toast.error(describeApiError(error)),
                        },
                      )
                    }
                  >
                    End
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      )}

      {/* The unallocated remainder, stated rather than left to be worked out. */}
      {owners.length > 0 ? (
        <p className="mt-3 border-t border-border pt-3 text-xs text-muted-foreground">
          {available > 0.001 ? (
            <>
              <span className="tabular font-medium text-foreground">{available.toFixed(2)}%</span>{" "}
              is unallocated.
            </>
          ) : (
            "Fully allocated."
          )}
        </p>
      ) : null}

      {adding ? (
        <div className="mt-4 space-y-3 border-t border-border pt-4">
          <div className="space-y-1.5">
            <Label htmlFor="owner-party">Owner</Label>
            <Select value={partyId} onValueChange={setPartyId}>
              <SelectTrigger id="owner-party">
                <SelectValue placeholder="Choose a person" />
              </SelectTrigger>
              <SelectContent>
                {candidates.map((party) => (
                  <SelectItem key={party.id} value={party.id}>
                    {party.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {candidates.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No one on file is an owner yet. Add them under People first.
              </p>
            ) : null}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="owner-share">Share</Label>
              <div className="flex items-center gap-1.5">
                <Input
                  id="owner-share"
                  value={share}
                  onChange={(event) => setShare(event.target.value.replace(/[^\d.]/g, ""))}
                  inputMode="decimal"
                  className="tabular"
                  placeholder={available.toFixed(0)}
                />
                <span className="text-sm text-muted-foreground">%</span>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="owner-from">Owned since</Label>
              <Input
                id="owner-from"
                type="date"
                value={fromDate}
                onChange={(event) => setFromDate(event.target.value)}
                className="tabular"
              />
            </div>
          </div>

          {Number(share) > available ? (
            <Pill tone="overdue">Only {available.toFixed(2)}% is available on this property</Pill>
          ) : null}

          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={
                !partyId ||
                share.trim() === "" ||
                Number(share) <= 0 ||
                Number(share) > available ||
                addOwnership.isPending
              }
              onClick={submit}
            >
              {addOwnership.isPending ? "Saving…" : "Add owner"}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setAdding(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
