package app.homejam.player

import androidx.media3.common.PlaybackException
import app.homejam.net.Track

/** One track of the queue, with what the player needs of it. */
data class Entry(
    val id: Long,
    val youtubeId: String,
    val title: String,
    val artist: String,
    val album: String? = null,
    val durationMs: Long = 0,
    val gainDb: Double? = null,
    val coverId: String? = null,
    val ready: Boolean = true,
    val flac: Boolean = false,
)

fun Track.toEntry() = Entry(
    id = id,
    youtubeId = youtubeId,
    title = title,
    artist = artist.name,
    album = album?.title,
    durationMs = durationMs,
    gainDb = gainDb,
    coverId = cover,
    ready = isReady,
    flac = sourceAudio?.flac == true,
)

enum class Interruption {
    /** Another app has the sound for a moment, a call for example, or has given it back. */
    SHORT,

    /** Another app plays music, or the headphones were unplugged: the music does not come back by itself. */
    LOST,
}

/** What the player tells the rest of the app: everything that was not asked of it. Main thread only. */
interface PlayerEvents {
    /** The track played to its end. The player already plays the next one, or has stopped at the end of the queue. */
    fun onEnded()

    /** The track cannot be loaded although there is a connection. */
    fun onBroken()

    /** Several tracks in a row could not be played, the player has stopped. */
    fun onFailed()

    /** The track is not on the device and there is no connection. Returns false when nothing else can play instead. */
    fun onUnreachable(): Boolean

    fun onInterruption(interruption: Interruption, playing: Boolean)
    fun onPosition(positionMs: Long, durationMs: Long)
    fun onWaiting(waiting: Boolean)

    /** A downloaded file is gone or broken; it plays from the server instead. */
    fun onMissing(youtubeId: String)
    fun onPlay(play: Play)
}

/** Whether a song may work in AAC when its FLAC stream failed. Without a connection it would not, and the song would stay
 * in AAC after a tunnel. */
suspend fun isFlacToBlame(errorCode: Int, isReachable: suspend () -> Boolean): Boolean {
    val isNetwork = errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED ||
        errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT
    return !isNetwork || isReachable()
}
