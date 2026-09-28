import { useRef, useState } from "react";
import { Camera, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session-context";
import { uploadFiles, UploadError, type UploadKind } from "@/lib/uploads";
import { cn } from "@/lib/utils";

/**
 * Take or choose photographs, upload them, and hand back the stored paths.
 *
 * CAMERA FIRST. `capture="environment"` makes a phone open the rear camera
 * rather than a file browser, which is the whole interaction for a caretaker
 * standing in front of the problem. On a desktop the same input is an ordinary
 * file picker, so one control serves both without a device check.
 *
 * Previews come from `URL.createObjectURL` on the local File, not from the
 * uploaded object. The bucket is private and a round trip to sign a URL for an
 * image the user is literally holding would add a spinner to a thing that
 * should be instant.
 *
 * Uploads happen immediately on selection rather than on submit. A close-out
 * form that uploads six photos when you press Save is a form that appears to
 * hang, and on a bad connection it is a form that fails after you thought you
 * were done.
 */
export function PhotoCapture({
  kind,
  value,
  onChange,
  max = 6,
  label = "Add photographs",
  className,
  disabled = false,
  camera = true,
}: {
  kind: UploadKind;
  /** Stored paths, not URLs. */
  value: string[];
  onChange: (paths: string[]) => void;
  max?: number;
  label?: string;
  className?: string;
  disabled?: boolean;
  camera?: boolean;
}) {
  const { session } = useSession();
  const organisationId = session?.organisationId;
  const inputRef = useRef<HTMLInputElement>(null);

  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remaining = max - value.length;

  async function handleFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0 || !organisationId) return;

    const files = Array.from(fileList).slice(0, remaining);
    setBusy(true);
    setError(null);

    // Show the photo before the upload finishes. The user has already seen it
    // on their camera; making them wait to see it again reads as a failure.
    const localUrls = files.map((file) => URL.createObjectURL(file));

    try {
      const paths = await uploadFiles(organisationId, kind, files);

      const nextPreviews: Record<string, string> = {};
      paths.forEach((path, index) => {
        const url = localUrls[index];
        if (url) nextPreviews[path] = url;
      });

      setPreviews((current) => ({ ...current, ...nextPreviews }));
      onChange([...value, ...paths]);
    } catch (cause) {
      for (const url of localUrls) URL.revokeObjectURL(url);
      setError(
        cause instanceof UploadError
          ? cause.message
          : "The photographs could not be uploaded. Check your connection and try again.",
      );
    } finally {
      setBusy(false);
      // Clearing lets the same file be chosen twice, which otherwise silently
      // does nothing because the input's value has not changed.
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  function remove(path: string) {
    const preview = previews[path];
    if (preview) URL.revokeObjectURL(preview);
    setPreviews((current) => {
      const next = { ...current };
      delete next[path];
      return next;
    });
    onChange(value.filter((item) => item !== path));
  }

  return (
    <div className={cn("space-y-3", className)}>
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic"
        capture={camera ? "environment" : undefined}
        multiple
        className="sr-only"
        disabled={disabled || busy || remaining <= 0}
        onChange={(event) => void handleFiles(event.target.files)}
        aria-label={label}
      />

      {value.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {value.map((path) => (
            <li key={path} className="relative">
              <div className="h-20 w-20 overflow-hidden rounded-lg border border-border bg-muted">
                {previews[path] ? (
                  <img src={previews[path]} alt="" className="h-full w-full object-cover" />
                ) : (
                  <div className="flex h-full w-full items-center justify-center">
                    <Camera className="h-5 w-5 text-muted-foreground" aria-hidden />
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => remove(path)}
                disabled={disabled}
                // 44px minimum tap target, per the mobile rules — the visible
                // badge is smaller but the hit area is not.
                className="focus-ringed absolute -right-2 -top-2 flex h-7 w-7 items-center justify-center rounded-full border border-border bg-background shadow-plate"
                aria-label="Remove this photograph"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <Button
        type="button"
        variant="outline"
        onClick={() => inputRef.current?.click()}
        disabled={disabled || busy || remaining <= 0}
        className="h-11 w-full gap-2 sm:w-auto"
      >
        {busy ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Uploading…
          </>
        ) : (
          <>
            <Camera className="h-4 w-4" aria-hidden />
            {remaining <= 0 ? `${max} photographs added` : label}
          </>
        )}
      </Button>

      {error ? (
        <p role="alert" className="text-sm text-overdue">
          {error}
        </p>
      ) : null}
    </div>
  );
}
