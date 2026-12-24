/** Chooses the cover of a track, or of all songs of an album (`/api/tracks/{id}/cover`). */
import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ImageOff, ImageUp } from "lucide-react";
import { defineMessages, useLocale, useT } from "../i18n";
import { errorMessage } from "../i18n/errors";
import { api } from "../lib/api";
import type { Album, CoverChoice, FoundCover } from "../lib/types";
import { Button } from "../ui/Button";
import { Dialog, DialogFooter } from "../ui/Dialog";
import { Spinner } from "../ui/Spinner";
import { useToast } from "../ui/Toast";
import { coverId } from "./coverId";
import type { EditFormProps } from "./editForm";
import { useChangeCover, type CoverPick } from "./mutations";

const messages = defineMessages({
  en: {
    heading: "Change cover",
    upload: "Upload image",
    uploadHint: "JPEG, PNG or WebP, up to 5 MB",
    own: "Your image",
    none: "No cover",
    original: "Original",
    current: "Current",
    song: "Song",
    single: "Single",
    ep: "EP",
    album: "Album",
    online: "From YouTube Music",
    nothingOnline: "Nothing found on YouTube Music.",
    wholeAlbum: "For all songs of “{album}”",
    cancel: "Cancel",
    save: "Save",
    done: "Cover changed: {title}",
  },
  de: {
    heading: "Cover ändern",
    upload: "Bild hochladen",
    uploadHint: "JPEG, PNG oder WebP, bis 5 MB",
    own: "Dein Bild",
    none: "Kein Cover",
    original: "Original",
    current: "Aktuell",
    song: "Song",
    single: "Single",
    ep: "EP",
    album: "Album",
    online: "Von YouTube Music",
    nothingOnline: "Auf YouTube Music wurde nichts gefunden.",
    wholeAlbum: "Für alle Songs von „{album}“",
    cancel: "Abbrechen",
    save: "Speichern",
    done: "Cover geändert: {title}",
  },
});

interface CoverFormProps extends EditFormProps {
  /** For the album the track is on: all of its songs get the cover. */
  album?: Pick<Album, "title" | "cover_youtube_id">;
}

interface CoverDialogProps extends Omit<CoverFormProps, "onSaved" | "onDirty"> {
  open: boolean;
}

export function CoverDialog({ open, ...props }: CoverDialogProps) {
  const t = useT(messages);
  return (
    <Dialog open={open} onClose={props.onClose} title={t("heading")}>
      <CoverForm {...props} onSaved={props.onClose} />
    </Dialog>
  );
}

/** What tells two picks apart. */
function keyOf(pick: CoverPick): string {
  if ("file" in pick) return "file";
  if ("url" in pick) return pick.url;
  return pick.cover_id ?? "none";
}

export function CoverForm({ onClose, onSaved, onDirty, track, album }: CoverFormProps) {
  const t = useT(messages);
  const locale = useLocale((state) => state.locale);
  const toast = useToast((state) => state.show);
  const change = useChangeCover();
  const fileInput = useRef<HTMLInputElement>(null);
  const shown = album ? album.cover_youtube_id : coverId(track);
  const [pick, setPick] = useState<CoverPick>({ cover_id: shown });
  const [wholeAlbum, setWholeAlbum] = useState(album !== undefined);
  const [upload, setUpload] = useState<{ file: File; url: string } | null>(null);

  const choices = useQuery({
    queryKey: ["track", track.id, "covers"],
    queryFn: () => api.get<CoverChoice[]>(`/api/tracks/${track.id}/covers`),
  });
  const found = useQuery({
    queryKey: ["ytmusic", "covers", track.id, track.title, track.artist.name, track.album?.title],
    queryFn: () => api.get<FoundCover[]>(`/api/tracks/${track.id}/covers/search`),
    staleTime: 10 * 60_000,
    retry: false,
  });

  useEffect(() => () => {
    if (upload) URL.revokeObjectURL(upload.url);
  }, [upload]);

  function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setUpload({ file, url: URL.createObjectURL(file) });
    setPick({ file });
  }

  function save() {
    change.mutate(
      { trackId: track.id, pick, wholeAlbum },
      {
        onSuccess: () => {
          toast(t("done", { title: wholeAlbum ? (track.album?.title ?? track.title) : track.title }));
          onSaved();
        },
      },
    );
  }

  function tile(value: CoverPick, label: string, content: ReactNode, second?: string) {
    const chosen = keyOf(value) === keyOf(pick);
    return (
      <button
        key={keyOf(value)}
        type="button"
        aria-pressed={chosen}
        className="group min-w-0 text-left"
        onClick={() => setPick(value)}
      >
        <span
          className={`relative flex aspect-square items-center justify-center overflow-hidden rounded-2xl bg-surface-hover text-text-muted ${
            chosen ? "ring-3 ring-accent" : "group-hover:brightness-110"
          }`}
        >
          {content}
          {chosen && (
            <span className="absolute right-1.5 bottom-1.5 flex size-6 items-center justify-center rounded-full bg-accent text-on-accent">
              <Check size={16} aria-hidden="true" />
            </span>
          )}
        </span>
        <span className="mt-1.5 block truncate text-sm font-medium">{label}</span>
        {second && <span className="block truncate text-xs text-text-muted">{second}</span>}
      </button>
    );
  }

  function picture(src: string) {
    return <img src={src} alt="" loading="lazy" className="h-full w-full object-cover" />;
  }

  function choiceLabel({ kind, title }: CoverChoice): string {
    // For an album "Original" would not say of which song.
    return kind === "album" || (album && kind === "original") ? title : t(kind);
  }

  // For an album also the cover it shows is a choice: its other songs may have another one.
  const unchanged = keyOf(pick) === (shown ?? "none") && !wholeAlbum;
  useEffect(() => onDirty?.(!unchanged), [unchanged]);

  return (
    <>
      <div className="space-y-5">
        {choices.isPending ? (
          <Spinner />
        ) : choices.isError ? (
          <p className="text-sm text-danger">{errorMessage(choices.error, locale)}</p>
        ) : (
          <div className="grid grid-cols-3 gap-3">
            {choices.data.map((choice) =>
              tile(
                { cover_id: choice.cover_id },
                choiceLabel(choice),
                picture(`/api/covers/${choice.cover_id}?size=120&original=true`),
              ),
            )}
            {upload && tile({ file: upload.file }, t("own"), picture(upload.url))}
            {tile({ cover_id: null }, t("none"), <ImageOff size={28} aria-hidden="true" />)}
          </div>
        )}
        <div>
          <input
            ref={fileInput}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            aria-label={t("upload")}
            onChange={handleFile}
          />
          <Button onClick={() => fileInput.current?.click()}>
            <ImageUp size={18} aria-hidden="true" />
            {t("upload")}
          </Button>
          <p className="mt-1.5 text-xs text-text-muted">{t("uploadHint")}</p>
        </div>
        <section>
          <h3 className="mb-2 font-semibold">{t("online")}</h3>
          {found.isPending ? (
            <Spinner />
          ) : found.isError ? (
            <p className="text-sm text-text-muted">{errorMessage(found.error, locale)}</p>
          ) : found.data.length === 0 ? (
            <p className="text-sm text-text-muted">{t("nothingOnline")}</p>
          ) : (
            <div className="grid grid-cols-3 gap-3">
              {found.data.map(({ url, title, kind, year }) =>
                tile({ url }, title, picture(url), year === null ? t(kind) : `${t(kind)} · ${year}`),
              )}
            </div>
          )}
        </section>
        {!album && track.album && (
          <label className="flex min-h-11 cursor-pointer items-center gap-3">
            <input
              type="checkbox"
              className="size-5 shrink-0"
              checked={wholeAlbum}
              onChange={(event) => setWholeAlbum(event.target.checked)}
            />
            <span className="min-w-0">{t("wholeAlbum", { album: track.album.title })}</span>
          </label>
        )}
        {change.error && <p className="text-sm text-danger">{errorMessage(change.error, locale)}</p>}
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          {t("cancel")}
        </Button>
        <Button variant="primary" disabled={unchanged || change.isPending} onClick={save}>
          {t("save")}
        </Button>
      </DialogFooter>
    </>
  );
}
