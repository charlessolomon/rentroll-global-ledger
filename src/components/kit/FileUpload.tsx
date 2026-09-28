import { useRef, useState } from "react";
import { FileText, Loader2, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session-context";
import { uploadFile, UploadError, type UploadKind } from "@/lib/uploads";
import { cn } from "@/lib/utils";

export function FileUpload({
  kind,
  value,
  onChange,
  label,
  accept = "application/pdf,image/jpeg,image/png,image/webp,image/heic",
  disabled = false,
  className,
}: {
  kind: UploadKind;
  value: string | null;
  onChange: (path: string | null) => void;
  label: string;
  accept?: string;
  disabled?: boolean;
  className?: string;
}) {
  const { session } = useSession();
  const organisationId = session?.organisationId;
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handle(files: FileList | null) {
    const file = files?.[0];
    if (!file || !organisationId) return;
    setBusy(true);
    setError(null);
    try {
      const path = await uploadFile(organisationId, kind, file);
      setFileName(file.name);
      onChange(path);
    } catch (cause) {
      setError(
        cause instanceof UploadError
          ? cause.message
          : "The file could not be uploaded. Check your connection and try again.",
      );
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <div className={cn("space-y-2", className)}>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        className="sr-only"
        disabled={disabled || busy}
        onChange={(event) => void handle(event.target.files)}
        aria-label={label}
      />
      {value ? (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2.5">
          <span className="flex min-w-0 items-center gap-2 text-sm">
            <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="truncate">{fileName ?? "File attached"}</span>
          </span>
          <button
            type="button"
            onClick={() => {
              setFileName(null);
              onChange(null);
            }}
            disabled={disabled}
            className="focus-ringed flex h-11 w-11 items-center justify-center rounded-md hover:bg-muted"
            aria-label="Remove this file"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : (
        <Button
          type="button"
          variant="outline"
          className="h-11 w-full gap-2"
          disabled={disabled || busy || !organisationId}
          onClick={() => inputRef.current?.click()}
        >
          {busy ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          ) : (
            <Upload className="h-4 w-4" aria-hidden />
          )}
          {busy ? "Uploading…" : label}
        </Button>
      )}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
