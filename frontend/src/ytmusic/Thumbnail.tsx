import { useState } from "react";
import { Music } from "lucide-react";

/** Remote cover or artist picture from YouTube Music, with a placeholder when it is missing or fails. */
export function Thumbnail({ url, className = "" }: { url: string | null; className?: string }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  if (url === null || failedUrl === url) {
    return (
      <div
        className={`flex shrink-0 items-center justify-center bg-surface-hover text-text-muted ${className}`}
        aria-hidden="true"
      >
        <Music size={18} />
      </div>
    );
  }
  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      className={`shrink-0 object-cover ${className}`}
      onError={() => setFailedUrl(url)}
    />
  );
}
