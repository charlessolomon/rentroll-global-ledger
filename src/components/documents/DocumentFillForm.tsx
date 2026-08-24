import { useState } from "react";
import { Lock } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Pill } from "@/components/kit/Pill";
import type { TemplateField } from "@/lib/queries";

/**
 * THE BLANKS IN A DOCUMENT, AS A FORM.
 *
 * Before this, a template's `variables` were substituted from record facts and
 * anything else had to be typed into the prose by hand. Which meant everything
 * only a person knows — the inventory of fixtures, who buys the generator
 * diesel, a negotiated break clause — was edited directly into a legal document
 * in a plain textarea, with no record of what was answered.
 *
 * TWO KINDS OF BLANK, AND THE DIFFERENCE MATTERS. A `record` field is resolved
 * from the tenancy or property and shown locked: the agent can see the rent the
 * document will carry, and cannot retype it into disagreement with the ledger.
 * An `entry` field is a real question, asked once, stored as data.
 *
 * REQUIRED MEANS REQUIRED. The server refuses to render with a required entry
 * field blank, because the alternative is an agreement that reaches a tenant
 * with a visible {{placeholder}} where a negotiated term should be.
 */
export function DocumentFillForm({
  fields,
  values,
  onChange,
  recordValues,
  disabled = false,
}: {
  fields: TemplateField[];
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
  /** Resolved figures for `record` fields, shown read-only. */
  recordValues?: Record<string, string>;
  disabled?: boolean;
}) {
  const [touched, setTouched] = useState<Set<string>>(new Set());

  const set = (key: string, value: string) => {
    onChange({ ...values, [key]: value });
  };

  const markTouched = (key: string) => {
    setTouched((current) => new Set(current).add(key));
  };

  if (fields.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        This template has no blanks to fill — everything in it comes from the record.
      </p>
    );
  }

  return (
    <div className="space-y-5">
      {fields.map((field) => {
        const id = `field-${field.key}`;
        const value = values[field.key] ?? "";
        const resolved = recordValues?.[field.key];
        const isRecord = field.source === "record";

        // Only complain once they have been in the field and left it empty.
        // Marking every required blank red before anyone has typed makes a form
        // look broken at the moment it opens.
        const missing =
          field.required && !isRecord && touched.has(field.key) && value.trim() === "";

        return (
          <div key={field.key} className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Label htmlFor={id}>
                {field.label}
                {field.required && !isRecord ? (
                  <span className="ml-1 text-overdue" aria-hidden>
                    *
                  </span>
                ) : null}
              </Label>

              {isRecord ? (
                <Pill tone="muted">
                  <Lock className="h-3 w-3" aria-hidden />
                  From the record
                </Pill>
              ) : null}
            </div>

            {isRecord ? (
              <>
                <Input
                  id={id}
                  value={resolved ?? "Resolved when the document is drafted"}
                  readOnly
                  disabled
                  className="tabular bg-muted"
                />
                {field.help ? <p className="text-xs text-muted-foreground">{field.help}</p> : null}
              </>
            ) : (
              <>
                {field.type === "textarea" ? (
                  <Textarea
                    id={id}
                    value={value}
                    onChange={(event) => set(field.key, event.target.value)}
                    onBlur={() => markTouched(field.key)}
                    placeholder={field.placeholder}
                    disabled={disabled}
                    rows={3}
                    aria-invalid={missing}
                  />
                ) : field.type === "select" ? (
                  <Select
                    value={value}
                    onValueChange={(next) => {
                      set(field.key, next);
                      markTouched(field.key);
                    }}
                    disabled={disabled}
                  >
                    <SelectTrigger id={id} aria-invalid={missing}>
                      <SelectValue placeholder="Choose" />
                    </SelectTrigger>
                    <SelectContent>
                      {(field.options ?? []).map((option) => (
                        <SelectItem key={option} value={option}>
                          {option}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : field.type === "checkbox" ? (
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id={id}
                      checked={value === "yes"}
                      onCheckedChange={(checked) => set(field.key, checked ? "yes" : "no")}
                      disabled={disabled}
                    />
                    <Label htmlFor={id} className="font-normal">
                      {field.placeholder ?? "Yes"}
                    </Label>
                  </div>
                ) : (
                  <Input
                    id={id}
                    type={field.type === "date" ? "date" : "text"}
                    inputMode={
                      field.type === "money" || field.type === "number" ? "decimal" : undefined
                    }
                    value={value}
                    onChange={(event) =>
                      set(
                        field.key,
                        // Money and number fields accept digits and one decimal
                        // point only — a stray currency symbol typed here would
                        // reach the rendered agreement verbatim.
                        field.type === "money" || field.type === "number"
                          ? event.target.value.replace(/[^\d.]/g, "")
                          : event.target.value,
                      )
                    }
                    onBlur={() => markTouched(field.key)}
                    placeholder={field.placeholder}
                    disabled={disabled}
                    className={field.type === "money" || field.type === "number" ? "tabular" : ""}
                    aria-invalid={missing}
                  />
                )}

                {missing ? (
                  <p className="text-xs text-overdue">
                    This one is needed before the document can be drafted.
                  </p>
                ) : field.help ? (
                  <p className="text-xs text-muted-foreground">{field.help}</p>
                ) : null}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Whether every required entry field has an answer. */
export function fillIsComplete(fields: TemplateField[], values: Record<string, string>): boolean {
  return fields.every(
    (field) =>
      !field.required || field.source === "record" || (values[field.key] ?? "").trim() !== "",
  );
}
