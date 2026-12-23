/**
 * Playing on without a gap. The browser needs a moment from `play()` to the first sound, and `ended` comes only after the
 * last one. So the next track is started this moment before the end, and the current one plays out in its own element.
 */

/** The end is awaited exactly from here on; `timeupdate` alone comes only four times a second. */
export const JOIN_AHEAD_MS = 1000;
/** Until it is measured. Better a few milliseconds of both tracks than a hole. */
const START_MS = 75;
const MAX_START_MS = 400;
const MEASURE_AFTER_MS = 500;

/** How long `play()` takes on this device, learned from every start of a loaded track. */
export class StartDelay {
  ms = START_MS;
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** Right after `play()` of an element that stands at its beginning. */
  measure(audio: HTMLAudioElement): void {
    this.cancel();
    const startedAt = performance.now();
    this.timer = setTimeout(() => {
      this.timer = null;
      const delay = performance.now() - startedAt - audio.currentTime * 1000;
      // Paused, moved or still loading: this says nothing about the start.
      if (audio.paused || audio.seeking || delay < 0 || delay > MAX_START_MS) return;
      this.ms += (delay - this.ms) / 2;
    }, MEASURE_AFTER_MS);
  }

  cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
