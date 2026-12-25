package app.homejam.player

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.homejam.net.PlayerContext
import app.homejam.net.Repeat
import app.homejam.net.Target
import app.homejam.net.Track

enum class PlayerRole {
    /** This app makes the sound, or nobody does. */
    LOCAL,

    /** Another device makes the sound and this app only controls it. */
    REMOTE,

    /** The player shows a party (`PartySync`); the own session waits. */
    PARTY,
}

/** Something the user should know about the active device. */
data class PlayerNotice(val code: String, val name: String? = null)

/**
 * What the player shows. The interface reads single properties, so a new position does not draw a list of tracks again.
 * Main thread only.
 */
class PlayerModel {
    var queue by mutableStateOf(emptyList<Track>())
        private set
    private var originalQueue: List<Track>? = null

    /** Positions in [queue] of what the user queued. */
    var queued by mutableStateOf(emptyList<Int>())
        private set
    var index by mutableIntStateOf(-1)
        private set
    var context by mutableStateOf(PlayerContext())
        private set
    var isPlaying by mutableStateOf(false)
        private set
    var shuffle by mutableStateOf(false)
        private set
    var smartShuffle by mutableStateOf(false)
        private set

    /** Ids of the tracks the smart shuffle added. */
    var suggested by mutableStateOf(emptySet<Long>())
        private set
    var repeat by mutableStateOf(Repeat.OFF)
        private set
    var positionMs by mutableLongStateOf(0)
        internal set
    var durationMs by mutableLongStateOf(0)
        internal set
    var role by mutableStateOf(PlayerRole.LOCAL)
        internal set

    /** The active device of the session, also when it is this one. */
    var target by mutableStateOf<Target?>(null)
        internal set

    /** The device that was asked to take over the music. */
    var pendingTarget by mutableStateOf<Target?>(null)
        internal set
    var waitingForNetwork by mutableStateOf(false)
        internal set

    /** Of this device. It belongs to the app and is multiplied with the volume of the phone. */
    var volume by mutableFloatStateOf(1f)
        internal set

    /** Changes when the player has to jump to [positionMs]. */
    var seeks = 0
        private set

    private val listeners = mutableListOf<() -> Unit>()

    val current: Track? get() = queue.getOrNull(index)

    /** Where the current track came from; null when the user queued it. */
    val source: PlayerContext? get() = context.takeIf { index !in queued }

    /** How many of the tracks after the current one the user queued; they come first. */
    val upcomingQueued: Int
        get() {
            val positions = queued.toSet()
            var end = index + 1
            while (end < queue.size && end in positions) end += 1
            return end - index - 1
        }

    /** What the shuffle button shows for this list. */
    fun shuffleMode(context: PlayerContext) = ShuffleMode.of(shuffle, smartShuffle, context)

    /** Whether the smart shuffle added this entry of the queue. */
    fun isSuggestion(position: Int) = queue.getOrNull(position)?.id in suggested && position !in queued

    /** Everything the queue rules work on. Not for the interface: reading it depends on all of it. */
    var state: PlayState
        get() = PlayState(queue, originalQueue, queued, index, context, isPlaying, positionMs, shuffle, repeat, seeks, smartShuffle)
        internal set(value) {
            queue = value.queue
            originalQueue = value.originalQueue
            queued = value.queued
            index = value.index
            context = value.context
            isPlaying = value.isPlaying
            positionMs = value.positionMs
            shuffle = value.shuffle
            smartShuffle = value.smartShuffle
            suggested = value.suggested
            repeat = value.repeat
            seeks = value.seeks
        }

    /** Called after every change of the session, not for a running position. */
    fun onChange(listener: () -> Unit) {
        listeners += listener
    }

    internal fun changed() {
        for (listener in listeners.toList()) listener()
    }

    internal fun reset() {
        state = PlayState(seeks = seeks + 1)
        durationMs = 0
        role = PlayerRole.LOCAL
        target = null
        pendingTarget = null
        waitingForNetwork = false
        changed()
    }

    /** Writes a like, or new details, of a track that is in the queue. */
    internal fun updateTrack(trackId: Long, change: (Track) -> Track) {
        fun update(list: List<Track>) = list.map { if (it.id == trackId) change(it) else it }
        if (queue.none { it.id == trackId && change(it) != it }) return
        queue = update(queue)
        originalQueue = originalQueue?.let(::update)
    }
}
