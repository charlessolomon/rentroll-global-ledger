import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { useInviteMember, useParties, useProperties } from "@/lib/queries";

/**
 * INVITING SOMEONE IN.
 *
 * Role decides what a person may do; scope decides which properties they may
 * do it to. They are independent, and the form keeps them visibly separate for
 * that reason — an Agent scoped to two properties and an Agent scoped to forty
 * hold identical permissions.
 *
 * The external roles (owner, tenant) additionally need a PERSON RECORD to
 * point at, because their screens resolve the signed-in user through
 * parties.user_id. An owner invited without one signs in successfully and sees
 * an empty portfolio, which reads as a bug and is really a missing link — so
 * the form requires it rather than allowing it.
 */

interface RoleOption {
  key: string;
  label: string;
  hint: string;
  external: boolean;
  scopable: boolean;
}

const ROLES: RoleOption[] = [
  {
    key: "admin",
    label: "Admin",
    hint: "Everything, including settings and invitations",
    external: false,
    scopable: false,
  },
  {
    key: "manager",
    label: "Manager",
    hint: "All operations in scope. No settings, no invitations",
    external: false,
    scopable: true,
  },
  {
    key: "agent",
    label: "Agent",
    hint: "Properties and tenancies in scope. Records payments, cannot void one",
    external: false,
    scopable: true,
  },
  {
    key: "finance",
    label: "Finance",
    hint: "All money organisation-wide. Voids payments, sends statements",
    external: false,
    scopable: false,
  },
  {
    key: "field",
    label: "Field / Caretaker",
    hint: "Assigned work orders and inspections. No money at all",
    external: false,
    scopable: true,
  },
  {
    key: "owner",
    label: "Owner",
    hint: "Sees only the properties they own",
    external: true,
    scopable: false,
  },
  {
    key: "tenant",
    label: "Tenant",
    hint: "Sees only their own tenancy",
    external: true,
    scopable: false,
  },
];

export function InviteMemberDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const invite = useInviteMember();
  const properties = useProperties();
  const parties = useParties();

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [roleKey, setRoleKey] = useState("agent");
  const [title, setTitle] = useState("");
  const [restrict, setRestrict] = useState(false);
  const [scopeIds, setScopeIds] = useState<string[]>([]);
  const [partyId, setPartyId] = useState("");

  const role = ROLES.find((option) => option.key === roleKey) ?? ROLES[2];
  const external = role?.external ?? false;

  const complete =
    name.trim() !== "" &&
    /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim()) &&
    (!external || partyId !== "") &&
    (!restrict || scopeIds.length > 0);

  const reset = () => {
    setName("");
    setEmail("");
    setTitle("");
    setRestrict(false);
    setScopeIds([]);
    setPartyId("");
  };

  const send = () => {
    invite.mutate(
      {
        email: email.trim().toLowerCase(),
        name: name.trim(),
        roleKey,
        ...(title.trim() === "" ? {} : { title: title.trim() }),
        // Omitted entirely rather than sent as null: unrestricted is the
        // absence of a scope, not an empty one.
        ...(restrict ? { scopePropertyIds: scopeIds } : {}),
        ...(external && partyId ? { partyId } : {}),
      },
      {
        onSuccess: (result) => {
          toast.success(
            result.invitationSent
              ? `Invitation sent to ${result.email}.`
              : `${result.email} already had an account and has been added.`,
          );
          onOpenChange(false);
          reset();
        },
        onError: (error) => {
          // Step-up is a specific, actionable refusal, not a generic failure:
          // the person needs to enrol a second factor, and saying "could not
          // invite" would send them looking for a permission problem instead.
          toast.error(
            error.code === "mfa_required"
              ? "Inviting someone requires a second factor. Enrol one, sign in again, then retry."
              : error.message,
          );
        },
      },
    );
  };

  const toggleProperty = (id: string) => {
    setScopeIds((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Invite someone</DialogTitle>
          <DialogDescription>
            They receive an email inviting them to set a password. Nothing is visible to them until
            they accept it.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="invite-name">Full name</Label>
            <Input
              id="invite-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Segun Oyelaran"
              maxLength={200}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="invite-email">Email</Label>
            <Input
              id="invite-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="segun@example.com"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="invite-role">Role</Label>
            <Select
              value={roleKey}
              onValueChange={(value) => {
                setRoleKey(value);
                setRestrict(false);
                setScopeIds([]);
                setPartyId("");
              }}
            >
              <SelectTrigger id="invite-role">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROLES.map((option) => (
                  <SelectItem key={option.key} value={option.key}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{role?.hint}</p>
          </div>

          {!external ? (
            <div className="space-y-1.5">
              <Label htmlFor="invite-title">Job title</Label>
              <Input
                id="invite-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="Letting Agent, Lagos"
                maxLength={120}
              />
            </div>
          ) : null}

          {external ? (
            <div className="space-y-1.5 rounded-lg border border-border bg-surface p-4">
              <Label htmlFor="invite-party">Which person record?</Label>
              <Select value={partyId} onValueChange={setPartyId}>
                <SelectTrigger id="invite-party">
                  <SelectValue placeholder="Choose a person" />
                </SelectTrigger>
                <SelectContent>
                  {(parties.data?.parties ?? []).map((party) => (
                    <SelectItem key={party.id} value={party.id}>
                      {party.name}
                      {party.email ? ` — ${party.email}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {roleKey === "owner"
                  ? "Their portfolio is whatever this person record owns. Without it they sign in to an empty screen."
                  : "Their portal shows whatever this person record rents. Without it they sign in to an empty screen."}
              </p>
            </div>
          ) : null}

          {role?.scopable ? (
            <div className="space-y-3 rounded-lg border border-border bg-surface p-4">
              <div className="flex items-start gap-2.5">
                <Checkbox
                  id="invite-restrict"
                  checked={restrict}
                  onCheckedChange={(value) => {
                    setRestrict(value === true);
                    if (value !== true) setScopeIds([]);
                  }}
                />
                <div className="space-y-0.5">
                  <Label htmlFor="invite-restrict" className="cursor-pointer">
                    Restrict to certain properties
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    Off means every property in the organisation, including ones added later.
                  </p>
                </div>
              </div>

              {restrict ? (
                <div className="space-y-2 border-t border-border pt-3">
                  {(properties.data?.properties ?? []).map((property) => (
                    <div key={property.id} className="flex items-center gap-2.5">
                      <Checkbox
                        id={`scope-${property.id}`}
                        checked={scopeIds.includes(property.id)}
                        onCheckedChange={() => toggleProperty(property.id)}
                      />
                      <Label
                        htmlFor={`scope-${property.id}`}
                        className="cursor-pointer font-normal"
                      >
                        {property.name}
                        <span className="ml-1.5 text-xs text-muted-foreground">
                          {property.city}
                        </span>
                      </Label>
                    </div>
                  ))}
                  {(properties.data?.properties ?? []).length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      There are no properties yet to scope anyone to.
                    </p>
                  ) : null}
                  {scopeIds.length === 0 ? (
                    <p className="text-xs text-overdue">Choose at least one property.</p>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={send} disabled={!complete || invite.isPending}>
            {invite.isPending ? "Sending…" : "Send invitation"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
