import { useState } from "react";
import { cn } from "@/lib/utils";

export function PhotoGallery({
  photos,
  alt,
  className,
}: {
  photos: string[];
  alt: string;
  className?: string;
}) {
  const [active, setActive] = useState(0);
  if (photos.length === 0) return null;
  const current = photos[Math.min(active, photos.length - 1)]!;

  return (
    <div className={cn("space-y-2", className)}>
      <div className="overflow-hidden rounded-xl border border-border bg-muted">
        <img
          src={current}
          alt={alt}
          loading="lazy"
          className="aspect-[16/9] w-full object-cover"
        />
      </div>
      {photos.length > 1 ? (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {photos.map((photo, index) => (
            <button
              key={photo}
              type="button"
              onClick={() => setActive(index)}
              aria-label={`${alt} photo ${index + 1}`}
              className={cn(
                "focus-ringed h-14 w-20 shrink-0 overflow-hidden rounded-md border-2 transition-colors",
                index === active ? "border-ring" : "border-transparent opacity-70 hover:opacity-100",
              )}
            >
              <img src={photo} alt="" loading="lazy" className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
