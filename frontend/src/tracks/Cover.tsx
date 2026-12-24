import { useEffect, useState } from "react";
import { Music } from "lucide-react";

interface CoverProps {
  /** `coverId(track)` or the `cover_youtube_id` of an album. */
  id: string | null;
  size: 120 | 600;
  className?: string;
}

export function Cover({ id, size, className = "" }: CoverProps) {
  const [failed, setFailed] = useState(false);
  const shape = className.includes("rounded") ? className : `rounded-xl ${className}`;

  useEffect(() => {
    setFailed(false);
  }, [id]);

  if (id === null || failed) {
    return (
      <div
        className={`flex items-center justify-center bg-surface-hover text-text-muted ${shape}`}
        aria-hidden="true"
      >
        <Music size={size === 120 ? 18 : 48} />
      </div>
    );
  }

  return (
    <img
      src={`/api/covers/${id}?size=${size}`}
      alt=""
      loading="lazy"
      className={`object-cover ${shape}`}
      onError={() => setFailed(true)}
    />
  );
}
