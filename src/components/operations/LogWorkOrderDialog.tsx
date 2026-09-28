import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { PhoneCall } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PhotoCapture } from "@/components/kit/PhotoCapture";
import { describeApiError } from "@/lib/form-errors";
import {
  useCreateWorkOrder,
  useProperties,
  useTenancies,
  type CreateWorkOrderInput,
} from "@/lib/queries";

const CHANNELS: Array<{ value: CreateWorkOrderInput["intakeChannel"]; label: string }> = [
  { value: "phone", label: "Phone call" },
  { value: "whatsapp", label: "WhatsApp message" },
  { value: "email", label: "Email" },
  { value: "walk_in", label: "In person / walk-in" },
  { value: "staff", label: "Spotted by staff" },
];

const NOT_A_TENANT = "__staff__";

function nowLocal(): string {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 16);
}

export function LogWorkOrderDialog() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [channel, setChannel] = useState<CreateWorkOrderInput["intakeChannel"]>("phone");
  const [receivedAt, setReceivedAt] = useState(nowLocal);
  const [reporter, setReporter] = useState("");
  const [propertyId, setPropertyId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [urgency, setUrgency] = useState<"low" | "normal" | "high" | "emergency">("normal");
  const [photos, setPhotos] = useState<string[]>([]);

  const { data: tenancyData } = useTenancies();
  const { data: propertyData } = useProperties();
  const create = useCreateWorkOrder();

  const tenancies = (tenancyData?.tenancies ?? []).filter(
    (tenancy) => tenancy.status !== "ended" && tenancy.status !== "cancelled",
  );
  const tenancy = tenancies.find((row) => row.id === reporter);
  const effectivePropertyId = tenancy ? tenancy.propertyId : propertyId;

  function reset() {
    setChannel("phone");
    setReceivedAt(nowLocal());
    setReporter("");
    setPropertyId("");
    setTitle("");
    setDescription("");
    setUrgency("normal");
    setPhotos([]);
    create.reset();
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!effectivePropertyId) return;
    const received = new Date(receivedAt);
    if (Number.isNaN(received.getTime()) || received.getTime() > Date.now() + 60_000) {
      toast.error("When it was received must be now or earlier.");
      return;
    }
    try {
      const result = await create.mutateAsync({
        propertyId: effectivePropertyId,
        ...(tenancy ? { unitId: tenancy.unitId, reportedByPartyId: tenancy.partyId } : {}),
        title: title.trim(),
        description: description.trim(),
        urgency,
        intakeChannel: channel,
        reportedAt: received.toISOString(),
        photoPaths: photos,
      });
      toast.success(`Work order ${result.reference} logged.`);
      setOpen(false);
      reset();
      void navigate({
        to: "/app/maintenance/$workOrderId",
        params: { workOrderId: result.id },
      });
    } catch (cause) {
      toast.error("The work order was not logged", { description: describeApiError(cause) });
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" className="gap-1.5">
          <PhoneCall className="h-4 w-4" aria-hidden /> Log a request
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Log a maintenance request</DialogTitle>
          <DialogDescription>
            For requests that arrive by phone, WhatsApp, email or in person. The tenant receives
            status updates from here on.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="wo-channel">How it came in</Label>
              <Select
                value={channel}
                onValueChange={(next) => setChannel(next as CreateWorkOrderInput["intakeChannel"])}
              >
                <SelectTrigger id="wo-channel">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CHANNELS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="wo-received">Received</Label>
              <Input
                id="wo-received"
                type="datetime-local"
                required
                max={nowLocal()}
                value={receivedAt}
                onChange={(event) => setReceivedAt(event.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="wo-reporter">Who reported it</Label>
            <Select value={reporter} onValueChange={setReporter}>
              <SelectTrigger id="wo-reporter">
                <SelectValue placeholder="Choose the tenant" />
              </SelectTrigger>
              <SelectContent>
                {tenancies.map((row) => (
                  <SelectItem key={row.id} value={row.id}>
                    {row.tenantName} · {row.propertyName} {row.unitLabel}
                  </SelectItem>
                ))}
                <SelectItem value={NOT_A_TENANT}>Not a tenant (staff, neighbour, owner)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {reporter === NOT_A_TENANT ? (
            <div className="space-y-1.5">
              <Label htmlFor="wo-property">Property</Label>
              <Select value={propertyId} onValueChange={setPropertyId}>
                <SelectTrigger id="wo-property">
                  <SelectValue placeholder="Choose a property" />
                </SelectTrigger>
                <SelectContent>
                  {(propertyData?.properties ?? []).map((property) => (
                    <SelectItem key={property.id} value={property.id}>
                      {property.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="wo-title">What is wrong?</Label>
            <Input
              id="wo-title"
              required
              minLength={3}
              maxLength={200}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Kitchen tap leaking"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="wo-description">Details from the call or message</Label>
            <Textarea
              id="wo-description"
              rows={3}
              maxLength={4000}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="wo-urgency">Urgency</Label>
            <Select value={urgency} onValueChange={(next) => setUrgency(next as typeof urgency)}>
              <SelectTrigger id="wo-urgency">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="emergency">Emergency</SelectItem>
                <SelectItem value="high">High</SelectItem>
                <SelectItem value="normal">Normal</SelectItem>
                <SelectItem value="low">Low</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label>Photos or screenshots (optional)</Label>
            <PhotoCapture
              kind="work-order"
              value={photos}
              onChange={setPhotos}
              label="Add photos or screenshots"
              max={6}
              camera={false}
            />
          </div>

          <DialogFooter>
            <Button
              type="submit"
              disabled={!effectivePropertyId || title.trim().length < 3 || create.isPending}
            >
              {create.isPending ? "Logging…" : "Log work order"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
