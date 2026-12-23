package app.betterspotify.party

import app.betterspotify.net.Party
import app.betterspotify.net.PartyEntry
import app.betterspotify.net.PartyView
import app.betterspotify.net.Repeat
import app.betterspotify.player.Entry
import app.betterspotify.player.Interruption
import app.betterspotify.player.PlayerCore
import app.betterspotify.player.Wanted
import app.betterspotify.player.toEntry
import kotlin.math.abs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What a speaker does about its distance to the common position. */
sealed interface Correction {
    data object None : Correction
    data object Jump : Correction

    /** Play with [speed] for [ms]. */
    data class Drift(val speed: Float, val ms: Long) : Correction

    companion object {
        /** Nobody hears less than this. */
        const val DEADBAND_MS = 15L

        /** Further away a jump is less disturbing than minutes at another speed. */
        const val JUMP_MS = 250L
        private const val RATE = 0.02

        /** [errorMs] above 0: this device is ahead. */
        fun of(errorMs: Long): Correction = when {
            abs(errorMs) <= DEADBAND_MS -> None
            abs(errorMs) > JUMP_MS -> Jump
            else -> Drift((if (errorMs > 0) 1 - RATE else 1 + RATE).toFloat(), (abs(errorMs) / RATE).toLong())
        }
    }
}

/**
 * Makes this device a speaker of a party: plays what the timeline of the server says, at the time it says. The player has the
 * whole queue and changes tracks by itself, with the repeat and the crossfade of the party; the server announces the same a
 * moment later. Main thread only.
 */
class PartyPlayer(
    private val core: PlayerCore,
    private val scope: CoroutineScope,
    private val clock: ServerClock,
    /** Goes on while the device sleeps. */
    private val now: () -> Long,
    /** Another app plays now: this device is no speaker any more. */
    private val onLost: () -> Unit,
    offsetMs: Long,
    private val saveOffset: (Long) -> Unit,
) {
    /** Above 0: this device is heard too late (Bluetooth), so it plays earlier. */
    var offsetMs = offsetMs
        set(value) {
            if (value == field) return
            field = value
            saveOffset(value)
            offsetJob?.cancel()
            // The slider moves in many small steps; only where it rests is worth a jump.
            offsetJob = scope.launch {
                delay(OFFSET_PAUSE_MS)
                jumpDue = true
                follow()
            }
        }

    private var party: Party? = null
    private var entries: List<PartyEntry> = emptyList()

    /** Until [clock] is measured, the time the server sent with its state is good enough. */
    private var roughOffsetMs = 0.0
    private var volume = 1f
    private var normalize = true

    /** The entries the player has. */
    private var shown: List<Entry>? = null
    private var jumpDue = false
    private var settleUntil = 0L
    private var samples = emptyList<Long>()

    /** From "play" to the sound; learned from the first measurement after it. */
    private var leadMs = 60L
    private var learning = false
    private var watcher: Job? = null
    private var starting: Job? = null
    private var drifting: Job? = null
    private var offsetJob: Job? = null

    /** [receivedAt] is when [view] arrived, on the clock [now]. */
    fun update(view: PartyView, entries: List<PartyEntry>, receivedAt: Long, volume: Float, normalize: Boolean) {
        val party = view.party ?: return stop()
        this.party = party
        this.entries = entries
        this.volume = volume
        this.normalize = normalize
        roughOffsetMs = party.nowMs - receivedAt
        clock.expect(view.epoch)
        clock.start()
        follow()
        if (watcher == null) {
            watcher = scope.launch {
                while (true) {
                    delay(SAMPLE_MS)
                    watch()
                }
            }
        }
    }

    fun stop() {
        if (party == null) return
        party = null
        entries = emptyList()
        shown = null
        for (job in listOf(watcher, starting, drifting, offsetJob)) job?.cancel()
        watcher = null
        starting = null
        clock.stop()
        core.setSpeed(1f)
    }

    fun interrupted(interruption: Interruption, playing: Boolean) {
        // The party goes on. After a call this device catches up, otherwise it is no speaker any more.
        if (interruption == Interruption.LOST && party?.isPlaying == true) {
            onLost()
        } else if (playing) {
            jumpDue = true
            follow()
        }
    }

    /** What sounds: the ticks while the speakers are matched, otherwise the current entry. */
    private class Line(val entries: List<Entry>, val index: Int, val startAtMs: Double?, val repeat: Repeat)

    private fun line(party: Party): Line? {
        val calibration = party.calibrationAtMs
        if (calibration != null) return Line(listOf(TICK), 0, calibration, Repeat.OFF)
        val index = entries.indexOfFirst { it.id == party.entryId }
        if (index < 0) return null
        val tracks = entries.map { it.track.toEntry() }
        // The very same list, so that the player does not compare it with every event.
        val same = shown?.takeIf { it == tracks } ?: tracks
        return Line(same, index, if (party.isPlaying) party.startAtMs else null, party.repeat)
    }

    /** Where this device should be now; negative before the common start. */
    private fun wantedMs(startAtMs: Double): Long =
        ((clock.now() ?: (now() + roughOffsetMs)) - startAtMs).toLong() + offsetMs

    /** Make the player do what the party says, unless it is only a moment ahead of the server. */
    private fun follow() {
        val party = party ?: return
        val line = line(party)
        if (line == null) {
            shown = null
            return core.clear()
        }
        val start = line.startAtMs
        val wanted = start?.let(::wantedMs) ?: party.positionMs
        if (party.calibrationAtMs == null && isAhead(party, wanted)) return

        val queue = line.entries.takeIf { it !== shown || core.entries.isEmpty() }
        shown = line.entries
        val moved = queue != null && core.entry?.id != line.entries[line.index].id || queue == null && core.index != line.index
        val early = start != null && wanted < 0
        val playing = start != null && !early
        val target = maxOf(0, wanted)
        val far = abs(target - core.positionMs) > Correction.JUMP_MS && now() >= settleUntil
        val begins = playing && !core.playing
        val jump = moved || far || jumpDue || begins
        jumpDue = false
        if (jump) settle(learn = playing)
        if (!jump && queue == null && playing == core.playing && !core.stuck) return refreshSettings(party, line, playing)
        // The sound comes a little after the command, so the player starts where the music will be then.
        val position = if (playing) target + leadMs else target
        show(party, line, queue, playing, position.takeIf { jump })
        starting?.cancel()
        if (early) {
            starting = scope.launch {
                delay(maxOf(0, -wantedMs(start) - leadMs))
                settle(learn = true)
                show(party, line, null, true, null)
            }
        }
    }

    /** The volume and the modes may be different although the music goes on as it was. */
    private fun refreshSettings(party: Party, line: Line, playing: Boolean) = show(party, line, null, playing, null)

    private fun show(party: Party, line: Line, queue: List<Entry>?, playing: Boolean, positionMs: Long?) = core.show(
        Wanted(
            queue = queue,
            index = line.index,
            playing = playing,
            positionMs = positionMs,
            repeat = line.repeat,
            volume = volume,
            normalize = normalize,
            crossfadeMs = party.crossfadeS * 1000L,
            party = true,
        ),
    )

    /** The player went on to the next track, and the server announces it in a moment. */
    private fun isAhead(party: Party, wantedMs: Long): Boolean {
        if (!party.isPlaying || !core.playing) return false
        if (entries.getOrNull(core.index)?.id != party.nextEntryId) return false
        // "Repeat one": the same entry, but at its beginning again.
        if (party.nextEntryId == party.entryId && core.positionMs > AHEAD_MS) return false
        val leftMs = (party.durationMs ?: return false) - party.overlapMs.toLong() - wantedMs
        return abs(leftMs) < AHEAD_MS
    }

    private fun settle(learn: Boolean) {
        settleUntil = now() + SETTLE_MS
        samples = emptyList()
        learning = learn
        drifting?.cancel()
        drifting = null
        core.setSpeed(1f)
    }

    private fun watch() {
        val party = party ?: return
        val line = line(party) ?: return
        val start = line.startAtMs ?: return
        val wanted = wantedMs(start)
        if (wanted < 0) return
        if (core.stuck) {
            // Loading failed, or the network was gone.
            if (now() >= settleUntil && !core.waiting) {
                jumpDue = true
                follow()
                settleUntil = now() + RETRY_MS
            }
            return
        }
        if (!core.sounding || core.fading || now() < settleUntil || drifting != null) return
        if (party.calibrationAtMs == null && isAhead(party, wanted)) return
        // The server is late with its news about the next track.
        if (core.index != line.index) return follow()
        samples = samples + (core.positionMs - wanted)
        if (samples.size < SAMPLES) return
        val error = samples.sorted()[SAMPLES / 2]
        samples = emptyList()
        if (learning) {
            learning = false
            leadMs = (leadMs - error).coerceIn(0, MAX_LEAD_MS)
        }
        when (val correction = Correction.of(error)) {
            Correction.None -> Unit
            Correction.Jump -> {
                jumpDue = true
                follow()
            }
            is Correction.Drift -> {
                core.setSpeed(correction.speed)
                drifting = scope.launch {
                    delay(correction.ms)
                    core.setSpeed(1f)
                    // What is already on its way to the speaker still has the other speed.
                    settleUntil = now() + SETTLE_MS
                    samples = emptyList()
                    drifting = null
                }
            }
        }
    }

    private companion object {
        const val SAMPLE_MS = 100L
        const val SAMPLES = 10

        /** After a start, a jump or another speed the position is not reliable for a moment. */
        const val SETTLE_MS = 1200L
        const val RETRY_MS = 5000L
        const val MAX_LEAD_MS = 600L
        const val OFFSET_PAUSE_MS = 150L

        /** So much earlier than the server the player may change the track, and so long the server may take to say it. */
        const val AHEAD_MS = 2000L

        /** Three minutes, as long as the server lets them tick. */
        val TICK = Entry(-1, PlayerCore.TICK, "", "", durationMs = 180_000)
    }
}
