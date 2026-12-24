/** Everything that can be changed about a track, in sections: details, cover, source, cut and analysis. */
import { useRef, useState } from "react";
import { AudioLines, Image, Pencil, Replace, Scissors } from "lucide-react";
import { defineMessages, useT } from "../i18n";
import type { Track } from "../lib/types";
import { Dialog } from "../ui/Dialog";
import { useToast } from "../ui/Toast";
import { AnalysisForm } from "./AnalysisForm";
import { CoverForm } from "./CoverDialog";
import { CutForm } from "./CutForm";
import { DetailsForm } from "./EditDetailsDialog";
import type { EditFormProps } from "./editForm";
import { useEditTrack } from "./mutations";
import { SourceForm } from "./SourceForm";

const messages = defineMessages({
  en: {
    heading: "Edit song",
    sections: "What to edit",
    details: "Details",
    cover: "Cover",
    source: "Source",
    cut: "Cut",
    analysis: "Analysis",
    detailsSaved: "Details changed: {title}",
  },
  de: {
    heading: "Song bearbeiten",
    sections: "Was bearbeiten",
    details: "Details",
    cover: "Cover",
    source: "Quelle",
    cut: "Schnitt",
    analysis: "Analyse",
    detailsSaved: "Details geändert: {title}",
  },
});

const SECTIONS = ["details", "cover", "source", "cut", "analysis"] as const;
type Section = (typeof SECTIONS)[number];

const ICONS = { details: Pencil, cover: Image, source: Replace, cut: Scissors, analysis: AudioLines };

interface EditTrackDialogProps {
  open: boolean;
  onClose: () => void;
  track: Track;
}

export function EditTrackDialog({ open, onClose, track }: EditTrackDialogProps) {
  const t = useT(messages);
  return (
    <Dialog open={open} onClose={onClose} title={t("heading")} fixedTop>
      <Sections onClose={onClose} track={track} />
    </Dialog>
  );
}

function Sections({ onClose, track }: Omit<EditTrackDialogProps, "open">) {
  const t = useT(messages);
  const [section, setSection] = useState<Section>("details");
  // Sections stay mounted once they were opened, so that nothing typed is lost on the way to another one.
  const [opened, setOpened] = useState<ReadonlySet<Section>>(new Set(["details"]));
  const dirty = useRef(new Set<Section>());

  const disabled: Partial<Record<Section, boolean>> = {
    source: track.status === "downloading" || track.status === "processing",
    cut: track.status !== "ready",
  };

  function show(next: Section) {
    setSection(next);
    setOpened((before) => new Set(before).add(next));
  }

  /** Closes the dialog, unless another section still has changes: then that one is next. */
  function handleSaved(saved: Section) {
    dirty.current.delete(saved);
    // The times of a cut belong to the audio that has just been replaced.
    if (saved === "source") dirty.current.delete("cut");
    const next = SECTIONS.find((name) => dirty.current.has(name));
    if (!next) {
      onClose();
      return;
    }
    setSection(next);
    setOpened(new Set(dirty.current));
  }

  function form(name: Section) {
    const props: EditFormProps = {
      track,
      onClose,
      onSaved: () => handleSaved(name),
      onDirty: (value) => {
        if (value) dirty.current.add(name);
        else dirty.current.delete(name);
      },
    };
    switch (name) {
      case "details":
        return <TrackDetailsForm {...props} />;
      case "cover":
        return <CoverForm {...props} />;
      case "source":
        return <SourceForm {...props} />;
      case "cut":
        return <CutForm {...props} active={section === "cut"} />;
      case "analysis":
        return <AnalysisForm {...props} />;
    }
  }

  return (
    <>
      <div role="group" aria-label={t("sections")} className="mb-5 grid grid-cols-5 gap-1.5 sm:gap-2">
        {SECTIONS.map((name) => {
          const Icon = ICONS[name];
          return (
            <button
              key={name}
              type="button"
              aria-pressed={name === section}
              disabled={disabled[name]}
              className={`flex h-14 min-w-0 flex-col items-center justify-center gap-1 rounded-2xl text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                name === section ? "bg-text text-canvas" : "bg-surface-raised enabled:hover:bg-surface-hover"
              }`}
              onClick={() => show(name)}
            >
              <Icon size={18} aria-hidden="true" />
              {t(name)}
            </button>
          );
        })}
      </div>
      {SECTIONS.filter((name) => opened.has(name)).map((name) => (
        <div key={name} hidden={name !== section}>
          {form(name)}
        </div>
      ))}
    </>
  );
}

function TrackDetailsForm({ track, onClose, onSaved, onDirty }: EditFormProps) {
  const t = useT(messages);
  const toast = useToast((state) => state.show);
  const edit = useEditTrack();
  return (
    <DetailsForm
      onClose={onClose}
      onDirty={onDirty}
      details={{
        title: track.title,
        artist: track.artist.name,
        album: track.album?.title ?? null,
        year: track.year,
      }}
      edit={edit}
      onSave={(changes) =>
        edit.mutate(
          { trackId: track.id, changes },
          {
            onSuccess: () => {
              toast(t("detailsSaved", { title: changes.title ?? track.title }));
              onSaved();
            },
          },
        )
      }
    />
  );
}
