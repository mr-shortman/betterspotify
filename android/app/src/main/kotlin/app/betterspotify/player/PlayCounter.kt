package app.betterspotify.player

data class Play(val trackId: Long, val playedMs: Long)

/**
 * Counts how long a track was heard (SPEC §4), like `player/history.ts` in the web app. It measures the time the sound
 * was on, so jumps need no special case. [clock] has to run on while the device sleeps.
 */
class PlayCounter(private val clock: () -> Long) {
    private var trackId: Long? = null
    private var durationMs = 0L
    private var playedMs = 0L
    private var counted = false
    private var soundSince: Long? = null

    fun start(trackId: Long?, durationMs: Long) {
        this.trackId = trackId
        this.durationMs = durationMs
        playedMs = 0
        counted = false
        if (soundSince != null) soundSince = clock()
    }

    /**
     * The play began on another device. From the threshold on it was already counted there; before it, the time heard
     * there counts here.
     */
    fun takeOver(trackId: Long, durationMs: Long, positionMs: Long) {
        start(trackId, durationMs)
        playedMs = positionMs
        counted = positionMs >= threshold()
    }

    fun sound(on: Boolean) {
        measure()
        soundSince = if (on) clock() else null
    }

    /** The play to report, once per play. */
    fun check(): Play? {
        measure()
        val id = trackId ?: return null
        if (counted || playedMs < threshold()) return null
        counted = true
        return Play(id, playedMs)
    }

    private fun measure() {
        val since = soundSince ?: return
        val now = clock()
        playedMs += now - since
        soundSince = now
    }

    private fun threshold(): Long = if (durationMs > 0) minOf(MIN_PLAY_MS, durationMs / 2) else MIN_PLAY_MS

    private companion object {
        const val MIN_PLAY_MS = 30_000L
    }
}
