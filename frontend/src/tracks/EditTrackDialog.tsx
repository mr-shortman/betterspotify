/** Edits a track's metadata (SPEC appendix B: PATCH /api/tracks/{id}). */
import type { Track } from "../lib/types";
import { EditDetailsDialog } from "./EditDetailsDialog";
import { useEditTrack } from "./mutations";

interface EditTrackDialogProps {
  open: boolean;
  onClose: () => void;
  track: Track;
}

export function EditTrackDialog({ open, onClose, track }: EditTrackDialogProps) {
  const edit = useEditTrack();
  return (
    <EditDetailsDialog
      open={open}
      onClose={onClose}
      details={{
        title: track.title,
        artist: track.artist.name,
        album: track.album?.title ?? null,
        year: track.year,
      }}
      edit={edit}
      onSave={(changes) => edit.mutate({ trackId: track.id, changes }, { onSuccess: onClose })}
    />
  );
}
