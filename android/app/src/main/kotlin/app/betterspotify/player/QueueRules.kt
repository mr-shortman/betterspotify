package app.betterspotify.player

/**
 * The part of the queue rules that has to work without the page: what comes after a track, and what the buttons of the
 * notification do. The web app (`player/store.ts`) and the server (`queue_rules.py`) follow the same rules, all run the
 * cases of `shared/queue-cases.json`; change them together. Everything that reorders the queue stays with those two.
 */
object QueueRules {
    const val RESTART_AFTER_MS = 3000L

    data class Step(val index: Int, val positionMs: Long, val playing: Boolean)

    private fun following(size: Int, index: Int, repeat: Repeat): Int? = when {
        size <= 0 -> null
        index + 1 < size -> index + 1
        repeat == Repeat.ALL -> 0
        else -> null
    }

    /** The next entry that [available] allows; the direct neighbour when there is none. */
    fun nextAvailable(size: Int, index: Int, repeat: Repeat, available: (Int) -> Boolean): Int? {
        val base = following(size, index, repeat) ?: return null
        var position = base
        repeat(size) {
            if (available(position)) return position
            position = following(size, position, repeat) ?: return base
        }
        return base
    }

    /** The "next" button: after the last track the queue begins again. */
    fun next(size: Int, index: Int, playing: Boolean, repeat: Repeat, playable: (Int) -> Boolean): Step? {
        if (size == 0) return null
        val next = following(size, index, repeat) ?: (0 until size).firstOrNull(playable)
        return if (next == null) Step(index, 0, false) else Step(next, 0, playing)
    }

    fun previous(index: Int, positionMs: Long, playing: Boolean): Step? = when {
        index < 0 -> null
        positionMs <= RESTART_AFTER_MS && index > 0 -> Step(index - 1, 0, playing)
        else -> Step(index, 0, playing)
    }

    /** The track played to its end. ExoPlayer does this by itself; the end of the queue is left to the player. */
    fun ended(size: Int, index: Int, repeat: Repeat): Step {
        if (repeat == Repeat.ONE) return Step(index, 0, true)
        val next = following(size, index, repeat) ?: return Step(index, 0, false)
        return Step(next, 0, true)
    }
}
