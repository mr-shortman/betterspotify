package app.betterspotify.session

import app.betterspotify.net.AppJson
import app.betterspotify.net.StreamEvent
import app.betterspotify.player.Cause
import app.betterspotify.player.Change
import app.betterspotify.player.Interruption
import app.betterspotify.player.MusicPlayer
import app.betterspotify.player.Repeat
import java.io.IOException
import kotlin.math.abs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

@Serializable
data class Speaker(val kind: String, val id: String, val volume: Float? = null)

@Serializable
data class Party(
    val id: String,
    @SerialName("queue_revision") val queueRevision: Long,
    @SerialName("entry_id") val entryId: Long? = null,
    @SerialName("next_entry_id") val nextEntryId: Long? = null,
    @SerialName("is_playing") val isPlaying: Boolean,
    @SerialName("position_ms") val positionMs: Long,
    @SerialName("duration_ms") val durationMs: Long? = null,
    /** The next entry begins this long before the end of the current one. */
    @SerialName("overlap_ms") val overlapMs: Double = 0.0,
    val repeat: Repeat = Repeat.OFF,
    @SerialName("crossfade_s") val crossfadeS: Int = 0,
    /** When position 0 is heard, on the clock of [nowMs]; null while paused. */
    @SerialName("start_at_ms") val startAtMs: Double? = null,
    @SerialName("now_ms") val nowMs: Double,
    val speakers: List<Speaker> = emptyList(),
)

@Serializable
data class PartyView(val epoch: String, val seq: Long, val party: Party? = null)

@Serializable
internal data class PartyEntry(val id: Long, val track: TrackData)

@Serializable
class PartyQueue internal constructor(
    @SerialName("queue_revision") val queueRevision: Long,
    internal val entries: List<PartyEntry>,
)

interface PartyApi {
    val clientId: String

    fun events(registration: String): Flow<StreamEvent>
    suspend fun alive(streamId: String): Alive
    suspend fun party(): PartyView
    suspend fun partyQueue(): PartyQueue
    suspend fun partyCommand(command: JsonObject): PartyView

    /** This device is no speaker any more. */
    suspend fun leaveSpeakers(): PartyView
}

/**
 * This device as a speaker of a party while the page sleeps; the page does the same in `nativeEngine.ts`. The server
 * decides what plays and when, so nothing is reported. Only what the user does at the notification goes there.
 *
 * Main thread only. One loop ([work]) sends one request at a time.
 */
class BackgroundParty(
    private val music: MusicPlayer,
    private val api: PartyApi,
    private val scope: CoroutineScope,
    private val clock: () -> Long,
    /** The party is over, this device left it, or the music is paused for a long time. */
    private val onReleased: () -> Unit,
) {
    private var job: Job? = null
    private var starting: Job? = null
    private val wake = Channel<Unit>(Channel.CONFLATED)
    private var epoch: String? = null
    private var seq = -1L
    private var known: Party? = null
    private var receivedAt = 0L
    private var offsetMs = 0L

    /** The entries of the player by their place, and the queue they belong to. */
    private var entryIds: List<Long> = emptyList()
    private var queueRevision: Long? = null

    /** The server moved something and the player has not followed yet. */
    private var due = false
    private var leaving = false
    private val commands = ArrayDeque<JsonObject>()
    private var index = -1
    private var pausedSince = 0L
    private val listener: (Change) -> Unit = ::onChange

    fun start(registration: String, offsetMs: Long = 0) {
        if (job != null) return
        this.offsetMs = offsetMs
        epoch = null
        seq = -1
        known = null
        entryIds = emptyList()
        queueRevision = null
        due = false
        leaving = false
        commands.clear()
        index = music.state.index
        pausedSince = clock()
        music.addListener(listener)
        job = scope.launch {
            launch { watch() }
            launch {
                followEvents({ api.events(registration) }, { id -> scope.launch { answer(id) } }, ::onEvent)
            }
            work()
        }
    }

    fun stop() {
        job?.cancel()
        job = null
        starting?.cancel()
        starting = null
        music.removeListener(listener)
    }

    // --- from the server ------------------------------------------------------------------------------------

    private fun onEvent(event: StreamEvent) {
        when (event.type) {
            "sync" -> AppJson.decodeFromString<SyncData>(event.data).party?.let(::receive)
            "party" -> receive(AppJson.decodeFromString<PartyView>(event.data))
        }
    }

    private suspend fun answer(streamId: String) {
        try {
            val alive = api.alive(streamId)
            if (alive.epoch != epoch || alive.partySeq > seq) receive(api.party())
        } catch (_: IOException) {
            // The stream notices by itself when it is dead.
        }
    }

    private fun receive(view: PartyView) {
        if (job == null || (view.epoch == epoch && view.seq < seq)) return
        epoch = view.epoch
        seq = view.seq
        val party = view.party
        val me = party?.speakers?.find { it.kind == "client" && it.id == api.clientId }
        if (party == null || me == null) return onReleased()
        if (me.volume != null && me.volume != music.volume) music.setVolume(me.volume)
        // With both the player changes the tracks like the server does.
        if (party.repeat != music.repeat) music.setRepeat(party.repeat)
        val crossfadeMs = party.crossfadeS * 1000L
        if (crossfadeMs != music.crossfadeMs) music.setCrossfade(crossfadeMs)
        known = party
        receivedAt = clock()
        due = true
        wake.trySend(Unit)
    }

    /** Where this device should be now; negative before the common start. */
    private fun position(party: Party): Long =
        if (party.startAtMs == null) party.positionMs
        else (party.nowMs - party.startAtMs).toLong() + clock() - receivedAt + offsetMs

    // --- one request at a time -------------------------------------------------------------------------------

    private suspend fun work() {
        while (true) {
            wake.receive()
            try {
                settle()
            } catch (_: IOException) {
                // The music plays on. The next event, or the next look at the clock, tries again.
            }
        }
    }

    private suspend fun settle() {
        while (true) {
            when {
                commands.isNotEmpty() -> receive(api.partyCommand(commands.removeFirst()))
                leaving -> {
                    leaving = false
                    receive(api.leaveSpeakers())
                }
                due -> follow(known ?: return)
                else -> return
            }
        }
    }

    private suspend fun follow(party: Party) {
        due = false
        val leftMs = (party.durationMs ?: Long.MAX_VALUE) - party.overlapMs.toLong() - (position(party) - offsetMs)
        val now = music.state
        // With "repeat one" the next entry is the same one, at its beginning again.
        val isNext = entryIds.getOrNull(now.index) == party.nextEntryId &&
            (party.nextEntryId != party.entryId || now.positionMs < AHEAD_MS)
        val isAhead = leftMs < AHEAD_MS && now.playing && isNext
        if (party.isPlaying && leftMs > 0 && isAhead) return
        if (party.isPlaying && leftMs <= 0) {
            // The next track began, here as well, and the server has not told it yet.
            val view = api.party()
            if (view.party?.entryId != party.entryId) receive(view)
            return
        }
        val queue = if (party.queueRevision == queueRevision) null else api.partyQueue()
        // Something newer arrived, or a button was pressed, while the queue was loading.
        val newest = known ?: return
        if (queue != null) {
            queueRevision = queue.queueRevision
            entryIds = queue.entries.map(PartyEntry::id)
        }
        val at = entryIds.indexOf(newest.entryId)
        val entries = queue?.entries?.map { it.track.entry() }
        starting?.cancel()
        if (at < 0) {
            if (entries != null) music.setQueue(entries, -1, null, Cause.SESSION)
            music.pause(Cause.SESSION)
            index = -1
            return
        }
        val position = position(newest)
        val state = music.state
        val trackId = (entries ?: music.entries).getOrNull(at)?.id
        val far = state.trackId != trackId || abs(position.coerceAtLeast(0) - state.positionMs) > TOLERANCE_MS
        val target = position.coerceAtLeast(0).takeIf { far }
        if (entries != null) {
            music.setQueue(entries, at, target, Cause.SESSION)
        } else if (state.index != at) {
            music.jump(at, target ?: state.positionMs, Cause.SESSION)
        } else if (target != null) {
            music.seek(target, Cause.SESSION)
        }
        index = at
        when {
            !newest.isPlaying -> if (music.state.playing) music.pause(Cause.SESSION)
            position < 0 -> {
                music.pause(Cause.SESSION)
                starting = scope.launch {
                    delay(-position)
                    music.play(Cause.SESSION)
                }
            }
            !music.state.playing -> music.play(Cause.SESSION)
        }
    }

    private suspend fun watch() {
        while (true) {
            delay(CHECK_MS)
            if (!music.state.playing && clock() - pausedSince >= BackgroundSession.RELEASE_MS) return onReleased()
            // Also catches up after loading slowly, and tries again what failed without a connection.
            due = known != null
            wake.trySend(Unit)
        }
    }

    // --- from the user ----------------------------------------------------------------------------------------

    private fun onChange(change: Change) {
        val before = index
        index = change.state.index
        if (!change.state.playing) pausedSince = clock()
        if (change.cause != Cause.USER) return
        val party = known ?: return
        if (change.interruption != null) {
            // The party goes on. After a call this device catches up, otherwise it is no speaker any more.
            if (change.interruption == Interruption.LOST && party.isPlaying) leaving = true
        } else if (change.entered) {
            val entry = entryIds.getOrNull(before) ?: return
            val target = entryIds.getOrNull(index)
            if (index > before + 1 || index == before - 1) {
                if (target != null) command("jump") { put("entry_id", target) }
            } else {
                command("next") { put("entry_id", entry) }
            }
        } else if (change.jumped) {
            val entry = entryIds.getOrNull(index) ?: return
            command("seek") {
                put("entry_id", entry)
                put("position_ms", change.state.positionMs)
            }
        } else if (change.state.playing != party.isPlaying) {
            command(if (change.state.playing) "play" else "pause")
        }
        wake.trySend(Unit)
    }

    private fun command(type: String, build: JsonObjectBuilder.() -> Unit = {}) {
        commands += buildJsonObject {
            put("type", type)
            build()
        }
    }

    companion object {
        const val CHECK_MS = 10_000L

        /** Smaller differences are not worth an audible jump. */
        private const val TOLERANCE_MS = 700L

        /** So much earlier than the server the player may change the track. */
        private const val AHEAD_MS = 2000L
    }
}
