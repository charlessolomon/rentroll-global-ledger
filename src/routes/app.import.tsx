import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { AlertTriangle, CheckCircle2, FileUp, Upload } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/shell/AppShell";
import { SectionHeading, StatTile } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { QueryError } from "@/components/kit/QueryState";
import {
  useCommitImport,
  useJurisdictions,
  usePreviewImport,
  type ImportRowInput,
} from "@/lib/queries";
import {
  IMPORT_COLUMNS,
  fixedOptionsFor,
  guessMapping,
  parseCsv,
  valueFor,
  type ImportMapping,
  type ParsedCsv,
} from "@/lib/csv";
import { uploadFile } from "@/lib/uploads";
import { useSession } from "@/lib/session-context";
import { cn } from "@/lib/utils";
import { describeApiError } from "@/lib/form-errors";

export const Route = createFileRoute("/app/import")({
  head: () => ({
    meta: [
      { title: "Import | Rentroll" },
      {
        name: "description",
        content:
          "Bring existing tenancies in from a spreadsheet: upload, map the columns, check what will be created, then confirm.",
      },
    ],
  }),
  component: ImportPage,
});

/**
 * BULK IMPORT — upload, map, preview, confirm.
 *
 * An agency arriving with sixty tenancies in a spreadsheet will not key them in
 * one at a time. This is the migration path, and its whole job is to be
 * trustworthy enough that somebody presses the button.
 *
 * FOUR STEPS, NO SKIPPING. The preview is not a formality: it is the same
 * resolver the commit runs, so every match, warning and refusal it shows is
 * exactly what the write will do. That is what makes the last step safe to
 * press.
 *
 * ALL OR NOTHING. A file with one bad row imports nothing. "48 of 60 imported"
 * leaves an agency working out which twelve, from a spreadsheet they have
 * already stopped looking at.
 */
function ImportPage() {
  const [parsed, setParsed] = useState<ParsedCsv | null>(null);
  const [fileName, setFileName] = useState("");
  const [mapping, setMapping] = useState<ImportMapping>({});
  const [elapsedRentOutstanding, setElapsedRentOutstanding] = useState(false);
  const [jurisdiction, setJurisdiction] = useState("");
  /** The agreement PDFs, keyed by filename so a row can find its own. */
  const [agreements, setAgreements] = useState<Map<string, File>>(new Map());
  const [uploading, setUploading] = useState(false);

  const { session } = useSession();
  const organisationId = session?.organisationId ?? "";

  const { data: jurisdictionData } = useJurisdictions();
  const preview = usePreviewImport();
  const commit = useCommitImport();

  const jurisdictions = jurisdictionData?.jurisdictions ?? [];

  const readFile = async (file: File) => {
    const text = await file.text();
    const result = parseCsv(text);

    if (result.headers.length === 0 || result.rows.length === 0) {
      toast.error("That file has no rows in it.");
      return;
    }

    setParsed(result);
    setFileName(file.name);
    setMapping(guessMapping(result.headers));
    preview.reset();
    commit.reset();
  };

  /** Turns the sheet plus the mapping into the rows the API takes. */
  const buildRows = (): ImportRowInput[] => {
    if (!parsed) return [];

    return parsed.rows.map((cells, index) => {
      const row: ImportRowInput = {
        // Numbered as the spreadsheet numbers them: the header is row 1, so the
        // first data row is 2. Anything else and a warning points at the wrong
        // line in the file the person is looking at.
        rowNumber: index + 2,
      };

      for (const column of IMPORT_COLUMNS) {
        // Either a cell from this row or a constant applied to every row —
        // valueFor knows which, so nothing here has to.
        const value = valueFor(mapping[column.key], cells);
        if (value !== "") row[column.key] = value;
      }

      return row;
    });
  };

  /**
   * Finds the file a row names.
   *
   * Case-insensitive, and tolerant of the folder prefix a spreadsheet often
   * carries ("agreements/flat-2.pdf"), because the person who typed the column
   * was describing where the file sat on their machine, not addressing our
   * upload.
   */
  const fileFor = (named: string | null | undefined): File | undefined => {
    if (!named) return undefined;
    const bare = named.split(/[\\/]/).pop()?.trim().toLowerCase() ?? "";
    return agreements.get(bare);
  };

  const namedFiles = parsed
    ? buildRows().filter((row) => (row.agreementFile ?? "").trim() !== "")
    : [];
  const matchedFiles = namedFiles.filter((row) => fileFor(row.agreementFile));

  const missingRequired = IMPORT_COLUMNS.filter(
    (column) => column.required && mapping[column.key] === undefined,
  );

  /**
   * Uploads the agreements, then commits.
   *
   * The PDFs go up FIRST and separately, so the commit itself carries nothing
   * but paths. The API's body limit is 1 MiB — a dozen scanned agreements would
   * blow through that several times over — and it means a failed upload is
   * reported before anything is written rather than half way through.
   */
  const runImport = async () => {
    const rows = buildRows();

    const withFiles = rows.filter((row) => fileFor(row.agreementFile));

    if (withFiles.length > 0) {
      setUploading(true);
      try {
        for (const row of withFiles) {
          const file = fileFor(row.agreementFile);
          if (!file) continue;
          row.agreementStoragePath = await uploadFile(organisationId, "document", file);
        }
      } catch (error) {
        setUploading(false);
        toast.error(
          error instanceof Error
            ? `Could not upload the agreements: ${error.message}`
            : "Could not upload the agreements.",
        );
        // Nothing has been written — the commit never ran.
        return;
      }
      setUploading(false);
    }

    commit.mutate(
      {
        rows,
        ...(jurisdiction ? { jurisdictionCode: jurisdiction } : {}),
        elapsedRentOutstanding,
      },
      {
        onSuccess: (outcome) =>
          toast.success(
            `Imported ${outcome.created.tenancies} tenancies and raised ` +
              `${outcome.created.charges} rent charges` +
              (outcome.created.agreements > 0
                ? `, plus ${outcome.created.agreements} agreements.`
                : "."),
          ),
        onError: (error) => toast.error(describeApiError(error)),
      },
    );
  };

  const canPreview = parsed !== null && missingRequired.length === 0;
  const result = preview.data;

  return (
    <AppShell title="Import tenancies" subtitle="Bring what you already have in from a spreadsheet">
      <div className="space-y-6">
        {/* 1 — the file */}
        <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
          <SectionHeading
            title="1. Choose a file"
            description="A CSV exported from a spreadsheet. Commas, semicolons and tabs all work."
          />

          <label
            className={cn(
              "focus-within:ring-ring flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border px-6 py-10 text-center transition-colors hover:bg-surface focus-within:ring-2",
            )}
          >
            <FileUp className="h-8 w-8 text-muted-foreground" aria-hidden />
            <span className="text-sm font-medium">
              {fileName || "Choose a CSV file, or drop one here"}
            </span>
            <span className="text-xs text-muted-foreground">
              {parsed
                ? `${parsed.rows.length} rows · ${parsed.headers.length} columns · ${
                    parsed.delimiter === "\t" ? "tab" : `"${parsed.delimiter}"`
                  } separated`
                : "Nothing is sent anywhere until you confirm at the end."}
            </span>
            <input
              type="file"
              accept=".csv,text/csv,text/plain"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void readFile(file);
              }}
            />
          </label>
        </section>

        {/* 1b — the agreements. Optional, and only worth showing once the
            file has been read: before that there is nothing to match against. */}
        {parsed ? (
          <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <SectionHeading
              title="Agreement PDFs (optional)"
              description="Add the signed agreements and they are filed against the tenancies they belong to."
            />

            <label className="focus-within:ring-ring flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border px-6 py-8 text-center transition-colors hover:bg-surface focus-within:ring-2">
              <FileUp className="h-6 w-6 text-muted-foreground" aria-hidden />
              <span className="text-sm font-medium">
                {agreements.size > 0
                  ? `${agreements.size} PDF${agreements.size === 1 ? "" : "s"} chosen`
                  : "Choose the PDFs"}
              </span>
              <span className="text-xs text-muted-foreground">
                Matched to rows by the filename in your Agreement PDF column.
              </span>
              <input
                type="file"
                accept="application/pdf"
                multiple
                className="sr-only"
                onChange={(event) => {
                  const chosen = Array.from(event.target.files ?? []);
                  setAgreements(
                    new Map(chosen.map((file) => [file.name.trim().toLowerCase(), file])),
                  );
                }}
              />
            </label>

            {namedFiles.length > 0 ? (
              <p
                className={cn(
                  "mt-3 text-sm",
                  matchedFiles.length === namedFiles.length ? "text-muted-foreground" : "text-due",
                )}
              >
                {matchedFiles.length} of {namedFiles.length} named agreements matched a file.
                {matchedFiles.length < namedFiles.length
                  ? " Rows whose file is missing still import — the agreement can be added later."
                  : ""}
              </p>
            ) : agreements.size > 0 ? (
              <p className="mt-3 text-sm text-due">
                No column names these files. Map your Agreement PDF column below so each one can
                find its tenancy.
              </p>
            ) : null}
          </section>
        ) : null}

        {/* 2 — the mapping */}
        {parsed ? (
          <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <SectionHeading
              title="2. Match the columns"
              description="We have guessed from your headings. Change anything that is wrong."
            />

            <div className="grid gap-4 sm:grid-cols-2">
              {IMPORT_COLUMNS.map((column) => {
                const chosen = mapping[column.key];
                // A sample from the first row, because a column called "Amount"
                // is far easier to identify by what is in it than by its name.
                const fixed = fixedOptionsFor(column.key);
                const sample = chosen === undefined ? null : valueFor(chosen, parsed.rows[0] ?? []);

                return (
                  <div key={column.key} className="space-y-1.5">
                    <Label htmlFor={`map-${column.key}`}>
                      {column.label}
                      {column.required ? (
                        <span className="ml-1 text-overdue" aria-hidden>
                          *
                        </span>
                      ) : null}
                    </Label>
                    <Select
                      value={
                        chosen === undefined
                          ? "none"
                          : chosen.source === "fixed"
                            ? `fixed:${chosen.value}`
                            : `column:${chosen.index}`
                      }
                      onValueChange={(value) =>
                        setMapping((current) => {
                          const next = { ...current };
                          if (value === "none") delete next[column.key];
                          else if (value.startsWith("fixed:"))
                            next[column.key] = {
                              source: "fixed",
                              value: value.slice("fixed:".length),
                            };
                          else
                            next[column.key] = {
                              source: "column",
                              index: Number(value.slice("column:".length)),
                            };
                          return next;
                        })
                      }
                    >
                      <SelectTrigger id={`map-${column.key}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">Not in this file</SelectItem>
                        {parsed.headers.map((header, index) => (
                          <SelectItem key={`${header}-${index}`} value={`column:${index}`}>
                            {header || `Column ${index + 1}`}
                          </SelectItem>
                        ))}
                        {fixed.length > 0 ? (
                          <>
                            <SelectSeparator />
                            <SelectLabel className="text-xs font-normal text-muted-foreground">
                              Or use the same value for every row
                            </SelectLabel>
                            {fixed.map((option) => (
                              <SelectItem key={option.value} value={`fixed:${option.value}`}>
                                {option.label}
                              </SelectItem>
                            ))}
                          </>
                        ) : null}
                      </SelectContent>
                    </Select>
                    {sample ? (
                      <p className="truncate text-xs text-muted-foreground">
                        {chosen?.source === "fixed" ? "Every row: " : "First row: "}
                        <span className="tabular">{sample}</span>
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>

            <div className="mt-5 space-y-1.5 border-t border-border pt-4">
              <Label htmlFor="import-jurisdiction">New properties belong to</Label>
              <Select value={jurisdiction} onValueChange={setJurisdiction}>
                <SelectTrigger id="import-jurisdiction" className="max-w-sm">
                  <SelectValue placeholder="Choose a jurisdiction" />
                </SelectTrigger>
                <SelectContent>
                  {jurisdictions.map((entry) => (
                    <SelectItem key={entry.code} value={entry.code}>
                      {entry.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                It decides the fee stack, the compliance rows and the notices. Properties already on
                file keep their own.
              </p>
            </div>

            {missingRequired.length > 0 ? (
              <p className="mt-4 text-sm text-overdue">
                Still to match: {missingRequired.map((column) => column.label).join(", ")}.
              </p>
            ) : null}

            <Button
              className="mt-4"
              disabled={!canPreview || preview.isPending}
              onClick={() =>
                preview.mutate(
                  {
                    rows: buildRows(),
                    ...(jurisdiction ? { jurisdictionCode: jurisdiction } : {}),
                  },
                  { onError: (error) => toast.error(describeApiError(error)) },
                )
              }
            >
              {preview.isPending ? "Checking…" : "Check the file"}
            </Button>
          </section>
        ) : null}

        {/* 3 — what would happen */}
        {preview.error ? <QueryError error={preview.error} /> : null}

        {result ? (
          <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <SectionHeading
              title="3. What this will create"
              description="Nothing has been written yet."
            />

            <div className="grid gap-4 sm:grid-cols-4">
              <StatTile label="Rows ready" footnote={`of ${result.summary.total}`}>
                <span className="tabular font-display font-semibold text-paid">
                  {result.summary.ready}
                </span>
              </StatTile>
              <StatTile label="New properties">
                <span className="tabular font-display font-semibold">
                  {result.summary.propertiesToCreate}
                </span>
              </StatTile>
              <StatTile label="New units">
                <span className="tabular font-display font-semibold">
                  {result.summary.unitsToCreate}
                </span>
              </StatTile>
              <StatTile label="New people" footnote="Existing ones are reused">
                <span className="tabular font-display font-semibold">
                  {result.summary.peopleToCreate}
                </span>
              </StatTile>
            </div>

            {/* Problems first, and grouped by severity — an error stops the
                import, a warning is a thing to check. Mixing them into one list
                makes both easy to skim past. */}
            {result.issues.length > 0 ? (
              <div className="mt-5 space-y-2">
                {result.issues.slice(0, 50).map((issue, index) => (
                  <div
                    key={`${issue.rowNumber}-${issue.field}-${index}`}
                    className={cn(
                      "flex items-start gap-2.5 rounded-lg border p-3 text-sm",
                      issue.severity === "error"
                        ? "border-overdue/40 bg-overdue-soft"
                        : "border-due/40 bg-due-soft",
                    )}
                  >
                    <AlertTriangle
                      className={cn(
                        "mt-0.5 h-4 w-4 shrink-0",
                        issue.severity === "error" ? "text-overdue" : "text-due",
                      )}
                      aria-hidden
                    />
                    <span>
                      <span className="font-medium">Row {issue.rowNumber}</span>{" "}
                      <span className="text-muted-foreground">({issue.field})</span> —{" "}
                      {issue.message}
                    </span>
                  </div>
                ))}
                {result.issues.length > 50 ? (
                  <p className="text-xs text-muted-foreground">
                    {result.issues.length - 50} more not shown.
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="mt-5 flex items-center gap-2 text-sm text-paid">
                <CheckCircle2 className="h-4 w-4" aria-hidden />
                Every row reads cleanly.
              </p>
            )}

            <div className="mt-5 overflow-x-auto rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Row</TableHead>
                    <TableHead>Property</TableHead>
                    <TableHead>Unit</TableHead>
                    <TableHead>Tenant</TableHead>
                    <TableHead className="text-right">Rent</TableHead>
                    <TableHead>Term</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {result.rows.slice(0, 100).map((row) => (
                    <TableRow
                      key={row.rowNumber}
                      className={cn(row.actions.tenancy === "blocked" && "opacity-50")}
                    >
                      <TableCell className="tabular text-xs text-muted-foreground">
                        {row.rowNumber}
                      </TableCell>
                      <TableCell className="text-sm">
                        {row.propertyName}
                        <ActionPill action={row.actions.property} />
                      </TableCell>
                      <TableCell className="text-sm">
                        {row.unitLabel}
                        <ActionPill action={row.actions.unit} />
                      </TableCell>
                      <TableCell className="text-sm">
                        {row.tenantName}
                        <ActionPill action={row.actions.party} />
                      </TableCell>
                      <TableCell className="tabular text-right text-sm">
                        {row.rentAmount}
                        <span className="block text-xs text-muted-foreground">
                          {row.rentCurrency} · {row.rentCycle}
                        </span>
                      </TableCell>
                      <TableCell className="tabular text-xs text-muted-foreground">
                        {row.startDate} → {row.endDate}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            {/* 4 — confirm */}
            <div className="mt-5 border-t border-border pt-4">
              {/* WHAT HAPPENS TO RENT FOR PERIODS THAT HAVE ALREADY FINISHED.

                  Importing a tenancy that started two years ago means raising
                  two years of rent periods, and the default answer to "is that
                  money owed?" is no: the agency collected it through whatever
                  they were using before. Raising it as live arrears would greet
                  them with a debt figure no tenant recognises. The periods are
                  still created — the ledger has to be complete and auditable —
                  and each is closed with a written reason saying why. */}
              <div className="mb-4 flex items-start justify-between gap-4 rounded-lg border border-border p-4">
                <div>
                  <Label htmlFor="import-elapsed-outstanding">
                    Rent for periods that have already ended is still owed
                  </Label>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {elapsedRentOutstanding
                      ? "Every elapsed rent period will be imported as an open balance, and will appear in arrears immediately."
                      : "Elapsed rent periods will be created and closed as settled before migration, so they are on the ledger but not counted as arrears. Turn this on only if these tenants genuinely still owe that rent."}
                  </p>
                </div>
                <Switch
                  id="import-elapsed-outstanding"
                  checked={elapsedRentOutstanding}
                  onCheckedChange={setElapsedRentOutstanding}
                />
              </div>

              {result.summary.blocked > 0 ? (
                <p className="text-sm text-overdue">
                  {result.summary.blocked} row{result.summary.blocked === 1 ? "" : "s"} cannot be
                  imported. Fix the file and check it again — nothing is imported while any row is
                  blocked.
                </p>
              ) : (
                <Button
                  disabled={commit.isPending || commit.isSuccess || uploading}
                  onClick={() => void runImport()}
                >
                  <Upload className="mr-1.5 h-4 w-4" aria-hidden />
                  {uploading
                    ? "Uploading agreements…"
                    : commit.isPending
                      ? "Importing…"
                      : commit.isSuccess
                        ? "Imported"
                        : `Import ${result.summary.ready} tenancies`}
                </Button>
              )}

              {commit.isSuccess ? (
                <p className="mt-3 flex items-center gap-2 text-sm text-paid">
                  <CheckCircle2 className="h-4 w-4" aria-hidden />
                  Created {commit.data.created.properties} properties, {commit.data.created.units}{" "}
                  units, {commit.data.created.people} people and {commit.data.created.tenancies}{" "}
                  tenancies, and raised {commit.data.created.charges} rent charges
                  {commit.data.created.chargesSettledOnMigration > 0
                    ? ` — ${commit.data.created.chargesSettledOnMigration} of them closed as settled before migration`
                    : ""}
                  .
                </p>
              ) : null}
            </div>
          </section>
        ) : null}
      </div>
    </AppShell>
  );
}

/** Whether this row will reuse something or make a new one. */
function ActionPill({ action }: { action: "match" | "create" | "blocked" }) {
  if (action === "blocked") return null;

  return (
    <Pill tone={action === "match" ? "muted" : "info"} className="ml-1.5">
      {action === "match" ? "existing" : "new"}
    </Pill>
  );
}
