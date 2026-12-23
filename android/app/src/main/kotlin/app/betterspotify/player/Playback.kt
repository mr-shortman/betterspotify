package app.betterspotify.player

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** One track of the queue, with everything that is needed without the page. */
@Serializable
data class Entry(
    val id: Long,
    val youtubeId: String,
    val title: String,
    val artist: String,
    val album: String? = null,
    val durationMs: Long = 0,
    val gainDb: Double? = null,
    val hasCover: Boolean = false,
    val ready: Boolean = true,
)

@Serializable
enum class Repeat {
    @SerialName("off")
    OFF,

    @SerialName("all")
    ALL,

    @SerialName("one")
    ONE,
}

data class PlayerState(
    val index: Int = -1,
    val trackId: Long? = null,
    /** What the user sees: also true while the player loads or waits for the network. */
    val playing: Boolean = false,
    val positionMs: Long = 0,
    val durationMs: Long = 0,
    val waiting: Boolean = false,
)

enum class Cause {
    /** The page asked for it and knows. */
    PAGE,

    /** The session on the server asked for it (`BackgroundSession`). */
    SESSION,

    /** Notification, headphones, another app that wants the sound. */
    USER,

    /** A track ended or could not be played. */
    AUTO,
}

enum class Interruption {
    /** Another app has the sound for a moment, a call for example, or has given it back. */
    SHORT,

    /** Another app plays music, or the headphones were unplugged: the music does not come back by itself. */
    LOST,
}

data class Change(
    val cause: Cause,
    val state: PlayerState,
    /** Another entry of the queue began. */
    val entered: Boolean = false,
    /** The position moved, but not by playing. */
    val jumped: Boolean = false,
    /** Stopped, because several tracks in a row could not be played. */
    val failed: Boolean = false,
    /** Set when it was not a button but the system. */
    val interruption: Interruption? = null,
)

/** What `BackgroundSession` needs of the player. Main thread only. */
interface MusicPlayer {
    val state: PlayerState
    val entries: List<Entry>
    val repeat: Repeat
    val volume: Float
    val crossfadeMs: Long

    fun addListener(listener: (Change) -> Unit)
    fun removeListener(listener: (Change) -> Unit)

    /** Without a position the current track plays on when it is still at [index]. */
    fun setQueue(entries: List<Entry>, index: Int, positionMs: Long?, cause: Cause)
    fun setRepeat(repeat: Repeat)
    fun setVolume(volume: Float)

    /** How long two tracks overlap; 0 is off. */
    fun setCrossfade(crossfadeMs: Long)
    fun jump(index: Int, positionMs: Long, cause: Cause)
    fun seek(positionMs: Long, cause: Cause)
    fun play(cause: Cause)
    fun pause(cause: Cause)
}
