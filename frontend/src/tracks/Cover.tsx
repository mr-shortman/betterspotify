import { useEffect, useState } from "react";
import { Music } from "lucide-react";

interface CoverProps {
  youtubeId: string;
  hasCover: boolean;
  size: 120 | 600;
  className?: string;
}

export function Cover({ youtubeId, hasCover, size, className = "" }: CoverProps) {
  const [failed, setFailed] = useState(false);
  const shape = className.includes("rounded") ? className : `rounded-xl ${className}`;

  useEffect(() => {
    setFailed(false);
  }, [youtubeId, hasCover]);

  if (!hasCover || failed) {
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
      src={`/api/covers/${youtubeId}?size=${size}`}
      alt=""
      loading="lazy"
      className={`object-cover ${shape}`}
      onError={() => setFailed(true)}
    />
  );
}
