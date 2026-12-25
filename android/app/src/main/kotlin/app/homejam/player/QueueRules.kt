package app.homejam.player

import app.homejam.net.PlayerContext
import app.homejam.net.Repeat
import app.homejam.net.Track
import kotlin.random.Random

/** The shared part of the session as this app sees it. */
data class PlayState(
    val queue: List<Track> = emptyList(),
    /** The context before it was shuffled, without what the user queued. */
    val originalQueue: List<Track>? = null,
    /** Positions in [queue] of what the user queued, in ascending order. */
    val queued: List<Int> = emptyList(),
    val index: Int = -1,
    val context: PlayerContext = PlayerContext(),
    val isPlaying: Boolean = false,
    val positionMs: Long = 0,
    val shuffle: Boolean = false,
    val repeat: Repeat = Repeat.OFF,
    /** Counts the starts of a track and the jumps in it, so that the player sees them also when nothing else changed. */
    val seeks: Int = 0,
    /** Only together with [shuffle]: the server adds songs that go with the playlist or the liked songs. */
    val smartShuffle: Boolean = false,
) {
    val current: Track? get() = queue.getOrNull(index)

    /** The position after the queued tracks that come next. */
    val queuedEnd: Int
        get() {
            val positions = queued.toSet()
            var end = index + 1
            while (end < queue.size && end in positions) end += 1
            return end
        }

    /** Ids of the tracks the smart shuffle added: neither queued nor part of the list. */
    val suggested: Set<Long>
        get() {
            if (!smartShuffle || originalQueue == null) return emptySet()
            val own = originalQueue.map(Track::id).toSet()
            val positions = queued.toSet()
            return queue.filterIndexed { position, track -> position !in positions && track.id !in own }.map(Track::id).toSet()
        }
}

/** Off, on, or with songs of the library that go with the list: these are added by the server. */
enum class ShuffleMode {
    OFF, ON, SMART;

    /** What the shuffle button switches to. */
    fun next(context: PlayerContext) = when (this) {
        OFF -> ON
        ON -> if (context.takesSuggestions) SMART else OFF
        SMART -> OFF
    }

    companion object {
        /** What the shuffle button shows for a list of this type. */
        fun of(shuffle: Boolean, smart: Boolean, context: PlayerContext) = when {
            !shuffle -> OFF
            smart && context.takesSuggestions -> SMART
            else -> ON
        }
    }
}

/** An album or an artist is complete as it is. */
private val PlayerContext.takesSuggestions get() = type == "playlist" || type == "liked"

/**
 * What the player actions do to the queue: the rules of `frontend/src/player/store.ts` and `queue_rules.py`. All of them run
 * the cases of `shared/queue-cases.json`; change them together.
 *
 * The queue is one list in the order it plays. `queued` names the positions of the tracks the user put there; the others
 * come from the context (playlist, album, …). What is queued and has not played yet always stands right after the current
 * track.
 */
class QueueRules(
    private val online: Boolean = true,
    /** Ready, and reachable now: online or downloaded. */
    private val isPlayable: (Track) -> Boolean = Track::isReady,
    private val random: () -> Double = Random::nextDouble,
) {
    /** What [clearUpcoming] drops. */
    enum class Part { ALL, QUEUED, CONTEXT }

    private data class Item(val track: Track, val queued: Boolean)

    private val PlayState.items: List<Item>
        get() {
            val positions = queued.toSet()
            return queue.mapIndexed { position, track -> Item(track, position in positions) }
        }

    private fun PlayState.with(items: List<Item>, index: Int) = copy(
        queue = items.map(Item::track),
        queued = items.indices.filter { items[it].queued },
        index = index,
    )

    // --- filling the queue -------------------------------------------------------------------------------

    /**
     * What the user queued stays and plays after the first track of the new context. Shuffle stays on: the track at [index]
     * begins and all others follow in any order. Only a radio has its own order.
     */
    fun playContext(state: PlayState, tracks: List<Track>, index: Int, context: PlayerContext): PlayState {
        val playable = tracks.filter(isPlayable)
        if (playable.isEmpty() && !online) return state
        val chosen = tracks.getOrNull(index)
        var start = if (chosen == null) -1 else playable.indexOfFirst { it.id == chosen.id }
        if (start < 0) start = minOf(maxOf(index, 0), playable.size - 1)
        val items = state.items
        val end = minOf(state.queuedEnd, items.size)
        val queued = items.subList(minOf(state.index + 1, end), end)
        if (state.shuffle && context.type != PlayerContext.RADIO) {
            val others = shuffled(playable.indices.filter { it != start }).take(maxOf(0, MAX_QUEUE - 1 - queued.size))
            val order = if (playable.isEmpty()) emptyList() else listOf(start) + others
            val mixed = insert(queued, context(order.map(playable::get)), 1)
            return begin(state, mixed, if (mixed.isEmpty()) -1 else 0, order.sorted().map(playable::get)).copy(context = context)
        }
        val all = insert(queued, context(playable), start + 1)
        return begin(state, all, if (start < 0 && queued.isNotEmpty()) 0 else start, null).copy(context = context)
    }

    /** Where "Play" of a whole list begins: at its first track, or with shuffle at any. */
    fun firstOf(state: PlayState, tracks: List<Track>): Int {
        val positions = tracks.indices.filter { isPlayable(tracks[it]) }
        return if (state.shuffle && positions.isNotEmpty()) positions[(random() * positions.size).toInt()] else 0
    }

    /**
     * The radio of a track begins with the track; when it plays already it goes on where it is. The server adds the songs that
     * follow. What the user queued stays.
     */
    fun startRadio(state: PlayState, track: Track): PlayState {
        val items = state.items
        val end = minOf(state.queuedEnd, items.size)
        val queued = items.subList(minOf(state.index + 1, end), end)
        val next = state.with(context(listOf(track)) + queued, 0).copy(
            originalQueue = null, context = PlayerContext(PlayerContext.RADIO, track.id), isPlaying = true, shuffle = false,
            smartShuffle = false,
            // Otherwise the first song would never end.
            repeat = Repeat.OFF,
        )
        return if (state.current?.id == track.id) next else restart(next)
    }

    fun playNext(state: PlayState, tracks: List<Track>) = enqueue(state, tracks, state.index + 1)

    /** After what is already queued, before the context goes on. */
    fun addToQueue(state: PlayState, tracks: List<Track>) = enqueue(state, tracks, state.queuedEnd)

    private fun enqueue(state: PlayState, tracks: List<Track>, at: Int): PlayState {
        val added = tracks.filter(Track::isReady).map { Item(it, true) }
        if (added.isEmpty()) return state
        if (state.queue.isEmpty()) return begin(state, added, 0, if (state.shuffle) emptyList() else null)
        val (items, index) = limit(insert(added, state.items, at), state.index)
        return state.with(items, index)
    }

    /** [original] is the order of the context when it is shuffled. */
    private fun begin(state: PlayState, items: List<Item>, index: Int, original: List<Track>?): PlayState {
        val (kept, start) = limit(items, index)
        val next = state.with(kept, start)
        val shuffle = original != null
        return restart(
            next.copy(
                originalQueue = original, shuffle = shuffle, smartShuffle = shuffle && state.smartShuffle, isPlaying = items.isNotEmpty(),
            ),
        )
    }

    // --- changing the queue ------------------------------------------------------------------------------

    /** Only the context is shuffled, what is queued keeps its order and place. */
    fun setShuffle(state: PlayState, mode: ShuffleMode): PlayState {
        val on = mode != ShuffleMode.OFF
        val smart = mode == ShuffleMode.SMART
        if (on == state.shuffle) return if (smart) state.copy(smartShuffle = true) else state
        val items = state.items
        val end = minOf(state.queuedEnd, items.size)
        val ownOrder = items.filterNot(Item::queued).map(Item::track)
        if (on) {
            val shuffled = items.subList(0, end) + shuffled(items.subList(end, items.size).filterNot(Item::queued))
            return state.with(shuffled, state.index).copy(shuffle = true, smartShuffle = smart, originalQueue = ownOrder)
        }
        val original = state.originalQueue ?: ownOrder
        val at = contextPosition(state, original)
        // A queued track or a suggestion that plays now is not part of the original order.
        val current = items.getOrNull(state.index)
        val isLoose = current != null && (current.queued || original.none { it.id == current.track.id })
        val first = minOf(if (isLoose) state.index else state.index + 1, end)
        val all = insert(items.subList(first, end), context(original), at + 1)
        val (restored, index) = limit(all, if (isLoose) at + 1 else at)
        return state.with(restored, index).copy(shuffle = false, smartShuffle = false, originalQueue = null)
    }

    /** A suggestion of the smart shuffle was added to [list]; when that plays, the track is part of it from now on. */
    fun acceptSuggestion(state: PlayState, trackId: Long, list: PlayerContext): PlayState {
        val original = state.originalQueue ?: return state
        if (state.context != list || trackId !in state.suggested) return state
        // The end is where the playlist has it, too.
        return state.copy(originalQueue = (original + state.queue.first { it.id == trackId }).takeLast(MAX_QUEUE))
    }

    /**
     * Only entries after the current one can be moved. An entry becomes queued or part of the context like the one whose
     * place it takes.
     */
    fun move(state: PlayState, from: Int, to: Int): PlayState {
        val movable = maxOf(0, state.index + 1) until state.queue.size
        if (from == to || from !in movable || to !in movable) return state
        val items = state.items.toMutableList()
        val queued = items[to].queued
        val moved = items.removeAt(from)
        var original = state.originalQueue
        if (original != null && queued != moved.queued) {
            val changed = original.toMutableList()
            if (!queued) {
                changed.add(contextPosition(state, original) + 1, moved.track)
            } else {
                val at = changed.indexOfFirst { it.id == moved.track.id }
                if (at >= 0) changed.removeAt(at)
            }
            original = changed.take(MAX_QUEUE)
        }
        items.add(to, moved.copy(queued = queued))
        return state.with(items, state.index).copy(originalQueue = original)
    }

    fun remove(state: PlayState, index: Int): PlayState {
        if (index !in state.queue.indices || index == state.index) return state
        val items = state.items.toMutableList()
        val removed = items.removeAt(index)
        var original = state.originalQueue
        if (!removed.queued && original != null) {
            val at = original.indexOfFirst { it.id == removed.track.id }
            if (at >= 0) original = original.toMutableList().apply { removeAt(at) }
        }
        return state.with(items, if (index < state.index) state.index - 1 else state.index).copy(originalQueue = original)
    }

    /** Drops what comes after the current entry: what the user queued, the rest of the context, or both. */
    fun clearUpcoming(state: PlayState, part: Part = Part.ALL): PlayState {
        val items = state.items
        val end = minOf(state.queuedEnd, items.size)
        var kept = items.take(if (part == Part.CONTEXT) end else state.index + 1)
        if (part == Part.QUEUED) kept = kept + items.drop(end)
        if (kept.size == items.size) return state
        val next = state.with(kept, state.index)
        if (part == Part.QUEUED) return next
        val ids = kept.filterNot(Item::queued).map { it.track.id }.toSet()
        return next.copy(originalQueue = state.originalQueue?.filter { it.id in ids })
    }

    // --- moving in it ------------------------------------------------------------------------------------

    /** When the entry belongs to the context, what is queued still comes next. */
    fun jump(state: PlayState, to: Int): PlayState {
        if (to !in state.queue.indices) return state
        val end = state.queuedEnd
        val next = if (to in state.index until end) {
            state.copy(index = to)
        } else {
            val items = state.items
            val before = items.take(to).filterNot(Item::queued)
            val after = items.drop(to + 1).filterNot(Item::queued)
            val queued = items.subList(state.index + 1, end)
            state.with(before + items[to] + queued + after, before.size)
        }
        return restart(next.copy(isPlaying = true))
    }

    fun play(state: PlayState) = if (state.current != null) state.copy(isPlaying = true) else state

    fun pause(state: PlayState) = state.copy(isPlaying = false)

    fun next(state: PlayState): PlayState {
        val index = nextIndex(state) ?: state.queue.indexOfFirst(isPlayable).takeIf { it >= 0 }
        return restart(if (index == null) state.copy(isPlaying = false) else goOn(state, index))
    }

    fun previous(state: PlayState): PlayState {
        val index = if (state.positionMs <= RESTART_AFTER_MS && state.index > 0) {
            state.queue.subList(0, state.index).indexOfLast { online || isPlayable(it) }
        } else {
            -1
        }
        return restart(if (index >= 0) state.copy(index = index) else state)
    }

    /** The track played to its end. */
    fun ended(state: PlayState): PlayState {
        if (state.repeat == Repeat.ONE) return restart(state.copy(isPlaying = true))
        // At the end of the queue "play" starts the last track again.
        val index = nextIndex(state) ?: return restart(state.copy(isPlaying = false))
        return restart(goOn(state, index))
    }

    fun seek(state: PlayState, positionMs: Long) =
        state.copy(positionMs = maxOf(0, positionMs), seeks = state.seeks + 1)

    /** What plays after the current track; without a connection only what is downloaded. */
    fun nextIndex(state: PlayState): Int? {
        val base = following(state, state.index) ?: return null
        if (online) return base
        var position: Int? = base
        repeat(state.queue.size) {
            val at = position ?: return base
            if (isPlayable(state.queue[at])) return at
            position = following(state, at)
        }
        return base
    }

    // --- helpers -----------------------------------------------------------------------------------------

    /** When the queue goes round, what was queued has played and is dropped, unless there is nothing else. */
    private fun goOn(state: PlayState, index: Int): PlayState {
        val dropped = state.queued.filter { it != index }.toSet()
        if (index >= state.index || dropped.isEmpty() || state.queued.size >= state.queue.size) return state.copy(index = index)
        val kept = state.items.filterIndexed { position, _ -> position !in dropped }
        return state.with(kept, index - dropped.count { it < index })
    }

    /**
     * Where the context stands in its original order; -1 when nothing of it has played. Suggestions of the smart shuffle have
     * no place in it.
     */
    private fun contextPosition(state: PlayState, original: List<Track>): Int {
        val own = original.map(Track::id).toSet()
        val played = state.items.take(state.index + 1).lastOrNull { !it.queued && it.track.id in own }
        return original.indexOfFirst { it.id == played?.track?.id }
    }

    private fun context(tracks: List<Track>) = tracks.map { Item(it, false) }

    private fun following(state: PlayState, index: Int): Int? = when {
        index + 1 < state.queue.size -> index + 1
        state.repeat == Repeat.ALL && state.queue.isNotEmpty() -> 0
        else -> null
    }

    private fun restart(state: PlayState) = state.copy(positionMs = 0, seeks = state.seeks + 1)

    private fun insert(added: List<Item>, into: List<Item>, at: Int): List<Item> {
        val position = at.coerceIn(0, into.size)
        return into.take(position) + added + into.drop(position)
    }

    /** Fisher-Yates. */
    private fun <T> shuffled(items: List<T>): List<T> {
        val list = items.toMutableList()
        for (i in list.lastIndex downTo 1) {
            val other = (random() * (i + 1)).toInt()
            val item = list[i]
            list[i] = list[other]
            list[other] = item
        }
        return list
    }

    private fun limit(items: List<Item>, index: Int): Pair<List<Item>, Int> {
        if (items.size <= MAX_QUEUE) return items to index
        val from = maxOf(0, index - KEEP_BEFORE)
        return items.drop(from).take(MAX_QUEUE) to index - from
    }

    companion object {
        const val MAX_QUEUE = 1000
        private const val KEEP_BEFORE = 100
        private const val RESTART_AFTER_MS = 3000L
    }
}
