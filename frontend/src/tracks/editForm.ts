import type { Track } from "../lib/types";

/** What the sections of `EditTrackDialog` have in common. Each one saves on its own. */
export interface EditFormProps {
  track: Track;
  onClose: () => void;
  onSaved: () => void;
  /** Told whether the form holds something that is not saved yet. */
  onDirty?: (dirty: boolean) => void;
}
