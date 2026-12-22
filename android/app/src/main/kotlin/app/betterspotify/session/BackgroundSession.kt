package app.betterspotify.session

import app.betterspotify.net.ApiException
import app.betterspotify.net.AppJson
import app.betterspotify.net.StreamEvent
import app.betterspotify.player.Cause
import app.betterspotify.player.Change
import app.betterspotify.player.Entry
import app.betterspotify.player.MusicPlayer
import java.io.IOException
import kotlin.math.abs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put

/** What the page knows about the session on the server when it goes to sleep. */
@Serializable
data class Handover(
    val revision: Long = -1,
    val positionRevision: Long = -1,
    val queueRevision: Long? = null,
    val originalQueue: List<Long>? = null,
    /** Positions of what the user queued. The server drops them when the queue goes round. */
    val queued: List<Int> = emptyList(),
    val context: Context = Context(),
    val shuffle: Boolean = false,
    /** The server has everything the page did. */
    val clean: Boolean = false,
    /** Age of the last thing the user did. */
    val actionAgeMs: Long = 0,
)

/**
 * The session with the server while the page sleeps: Android slows its JavaScript down or stops it.
 * It is the background half of `player/session.ts` with the same client id, and only one of the two works at a time:
 * it reports where the music is, tells the server about track changes and buttons, and does what other devices ask for.
 *
 * Main thread only. One loop ([work]) sends one request at a time; everything else only leaves a note and wakes it.
 */
class BackgroundSession(
    private val music: MusicPlayer,
    private val api: SessionApi,
    private val scope: CoroutineScope,
    private val clock: () -> Long,
    /** Paused for [RELEASE_MS]: the server gives the device up as well. */
    private val onReleased: () -> Unit,
) {
    /** What happened on this device and the server does not know. */
    private data class Pending(val entered: Boolean, val moved: Boolean, val playing: Boolean, val automatic: Boolean) {
        operator fun plus(later: Pending) = Pending(
            entered || later.entered,
            moved || later.moved,
            playing || later.playing,
            automatic && later.automatic,
        )
    }

    private var job: Job? = null
    private val wake = Channel<Unit>(Channel.CONFLATED)
    private var handover = Handover()

    /** The session as the server and this device agree on it. */
    private var known: Session? = null
    private var pending: Pending? = null
    private var incoming: Session? = null
    private var reportDue = false
    private var sending = false

    /** Another device makes the sound. The music stays loaded, so that "play" can bring it back. */
    private var elsewhere = false
    private var epoch: String? = null
    private var seq = -1L
    private var lastActionAt = 0L
    private var pausedSince = 0L
    private val listener: (Change) -> Unit = ::onChange

    val running: Boolean get() = job != null

    fun start(handover: Handover, registration: String) {
        if (job != null) return
        this.handover = handover
        known = null
        pending = null
        incoming = null
        reportDue = false
        sending = false
        elsewhere = false
        epoch = null
        seq = -1
        lastActionAt = clock() - handover.actionAgeMs
        pausedSince = clock()
        music.addListener(listener)
        job = scope.launch {
            launch { watch() }
            launch { listen(registration) }
            work()
        }
        wake.trySend(Unit)
    }

    /** The page takes over again. True when the server does not know everything that happened. */
    fun stop(): Boolean {
        val running = job ?: return false
        running.cancel()
        job = null
        music.removeListener(listener)
        return pending != null || sending || (known == null && !handover.clean)
    }

    // --- notes -------------------------------------------------------------------------------------------

    private fun onChange(change: Change) {
        if (!change.state.playing) pausedSince = clock()
        if (change.cause == Cause.SESSION || change.cause == Cause.PAGE) return
        if (change.cause == Cause.USER) lastActionAt = clock()
        val before = known
        val note = Pending(
            entered = change.entered,
            moved = change.jumped,
            playing = pending?.playing == true || before == null || elsewhere || change.state.playing != before.isPlaying,
            automatic = change.cause == Cause.AUTO,
        )
        if (!note.entered && !note.moved && !note.playing) return
        pending = pending?.plus(note) ?: note
        wake.trySend(Unit)
    }

    private suspend fun watch() {
        while (true) {
            delay(REPORT_MS)
            if (!music.state.playing && clock() - pausedSince >= RELEASE_MS) {
                onReleased()
                return
            }
            // Also tries again what failed without a connection.
            reportDue = true
            wake.trySend(Unit)
        }
    }

    private suspend fun listen(registration: String) {
        var failures = 0
        while (true) {
            var streamId: String? = null
            try {
                api.events(registration).collect { event ->
                    failures = 0
                    if (event.type == "sync") streamId = AppJson.decodeFromString<SyncData>(event.data).streamId
                    val id = streamId
                    if (event.type == "ping" && id != null) scope.launch { answer(id) }
                    onEvent(event)
                }
            } catch (_: IOException) {
                // Connect again below.
            } catch (_: IllegalArgumentException) {
                // An event of a newer server.
            }
            delay(RECONNECT_MS[minOf(failures, RECONNECT_MS.lastIndex)])
            failures += 1
        }
    }

    private fun onEvent(event: StreamEvent) {
        when (event.type) {
            "sync" -> receive(AppJson.decodeFromString<SyncData>(event.data).player)
            "player" -> receive(AppJson.decodeFromString<Session>(event.data))
            "player_volume" -> {
                val data = AppJson.decodeFromString<VolumeData>(event.data)
                seq = maxOf(seq, data.seq)
                if (!elsewhere && data.volume != null) music.setVolume(data.volume)
            }
            "transfer_request" -> {
                val transfer = AppJson.decodeFromString<TransferData>(event.data).transferId
                scope.launch {
                    try {
                        receive(api.accept(transfer))
                    } catch (_: IOException) {
                        // Too late or no connection: the music stays where it is.
                    }
                }
            }
        }
    }

    /** Proves that the app runs, and finds out whether an event was missed. */
    private suspend fun answer(streamId: String) {
        try {
            val alive = api.alive(streamId)
            if (alive.epoch != epoch || alive.seq > seq) receive(api.session())
        } catch (_: IOException) {
            // The stream notices by itself when it is dead.
        }
    }

    /** Remember the newest state; false for one that something newer has overtaken. */
    private fun note(session: Session): Boolean {
        if (session.epoch == epoch && session.seq < seq) return false
        epoch = session.epoch
        seq = session.seq
        return true
    }

    private fun receive(session: Session) {
        if (job == null || !note(session)) return
        incoming = session
        wake.trySend(Unit)
    }

    // --- one request at a time ---------------------------------------------------------------------------

    private suspend fun work() {
        while (true) {
            wake.receive()
            try {
                settle()
            } catch (_: ApiException) {
                // The login is gone or the server is not well: the next report tries again.
            } catch (_: IOException) {
                // The music plays on; what is pending goes out with the next report.
            }
        }
    }

    private suspend fun settle() {
        if (known == null) begin()
        while (true) {
            val session = incoming
            when {
                pending != null -> push()
                // An answer that arrived meanwhile was newer.
                session != null && session.epoch == epoch && session.seq < seq -> incoming = null
                session != null -> {
                    incoming = null
                    try {
                        apply(session)
                    } catch (e: IOException) {
                        incoming = incoming ?: session
                        throw e
                    }
                }
                reportDue -> report()
                else -> return
            }
        }
    }

    /** The page may have gone to sleep with a request on its way, so the server decides nothing unless the page was done. */
    private suspend fun begin() {
        val session = api.session()
        note(session)
        incoming = null
        if (handover.clean || agrees(session)) {
            known = session.copy(
                queueRevision = handover.queueRevision ?: -1,
                positionRevision = if (agrees(session)) session.positionRevision else handover.positionRevision,
            )
            apply(session)
        } else if (music.state.playing || isMe(session)) {
            claim()
        } else {
            known = session.copy(queueRevision = -1)
            apply(session)
        }
        reportDue = true
    }

    private fun agrees(session: Session): Boolean {
        val state = music.state
        return isMe(session) && session.trackId == state.trackId && session.index == state.index &&
            session.isPlaying == state.playing
    }

    private suspend fun push() {
        val change = pending ?: return
        val base = known ?: return
        pending = null
        sending = true
        try {
            if (elsewhere) {
                if (music.state.playing) apply(api.transferHere(), force = true)
                return
            }
            val session = api.patch(base.revision, change.automatic, changes(change))
            note(session)
            if (session.revision == base.revision + 1) known = session else apply(session, force = true)
            reportDue = music.state.playing
        } catch (e: ApiException) {
            when {
                e.code == "player_conflict" || e.code == "not_active" -> conflict(change)
                e.status >= 500 -> keep(change, e)
                // Refused: show what the server has.
                else -> apply(api.session(), force = true)
            }
        } catch (e: IOException) {
            keep(change, e)
        } finally {
            sending = false
        }
    }

    private fun keep(change: Pending, error: IOException): Nothing {
        pending = pending?.let { change + it } ?: change
        throw error
    }

    private fun changes(change: Pending) = buildJsonObject {
        val state = music.state
        if (change.entered) put("index", state.index)
        if (change.entered || change.moved) put("position_ms", state.positionMs)
        if (change.playing || change.entered) put("is_playing", state.playing)
    }

    /** Somebody else was faster, or the server gave this device up while there was no connection. */
    private suspend fun conflict(change: Pending) {
        val session = try {
            api.session()
        } catch (e: IOException) {
            keep(change, e)
        }
        note(session)
        val base = known
        val sameQueue = session.queueRevision == base?.queueRevision
        when {
            !isMe(session) && music.state.playing -> claim()
            // The user's press counts once more on what is there now.
            sameQueue && !change.automatic && (isMe(session) || session.active == null) -> {
                known = session
                pending = pending?.let { change + it } ?: change
            }
            else -> apply(session, force = true)
        }
    }

    private suspend fun report() {
        reportDue = false
        val base = known ?: return
        val state = music.state
        if (elsewhere || !state.playing) return
        val session = try {
            api.progress(base.positionRevision, state.positionMs, state.durationMs, !state.waiting, music.volume)
        } catch (e: ApiException) {
            if (e.code != "not_active") throw e
            // Playing although this device is not the active one: the server missed the reports.
            if (music.state.playing) claim()
            return
        }
        if (note(session)) incoming = session
    }

    private suspend fun claim() {
        val state = music.state
        if (state.trackId == null) return
        val change = pending
        pending = null
        sending = true
        val session = try {
            api.claim(
                buildJsonObject {
                    put("action_age_ms", clock() - lastActionAt)
                    put("is_playing", state.playing)
                    put("position_ms", state.positionMs)
                    put("state", buildJsonObject {
                        put("queue", ids(music.entries.map(Entry::id)))
                        put("original_queue", handover.originalQueue?.let(::ids) ?: JsonNull)
                        put("queued", JsonArray(handover.queued.map(::JsonPrimitive)))
                        put("index", state.index)
                        put("context", AppJson.encodeToJsonElement(handover.context))
                        put("shuffle", handover.shuffle && handover.originalQueue != null)
                        put("repeat", AppJson.encodeToJsonElement(music.repeat))
                    })
                },
            )
        } catch (e: IOException) {
            if (change != null) pending = pending?.let { change + it } ?: change
            throw e
        } finally {
            sending = false
        }
        note(session)
        if (isMe(session)) {
            elsewhere = false
            known = session
        } else {
            apply(session, force = true)
        }
    }

    private fun ids(list: List<Long>) = JsonArray(list.map(::JsonPrimitive))

    private fun isMe(session: Session): Boolean = session.active?.kind == "client" && session.active.id == api.clientId

    /** Make the player do what [session] says. */
    private suspend fun apply(session: Session, force: Boolean = false) {
        if (session.active != null && !isMe(session)) {
            elsewhere = true
            known = session
            music.pause(Cause.SESSION)
            return
        }
        if (session.active == null && music.state.playing && !force) {
            claim()
            return
        }
        val before = known
        val queue = if (session.queueRevision != before?.queueRevision) load(session) else null
        // Pressed or changed the track while the queue was loading: that comes first.
        if (pending != null && !force) {
            incoming = incoming ?: session
            return
        }
        val state = music.state
        val wasElsewhere = elsewhere
        elsewhere = false
        known = session
        val jumped = wasElsewhere || session.positionRevision != before?.positionRevision
        val sameTrack = session.trackId == state.trackId
        val position = session.positionMs.takeIf { !sameTrack || (jumped && abs(it - state.positionMs) > MIN_JUMP_MS) }
        if (queue != null) {
            music.setQueue(queue, session.index, position, Cause.SESSION)
        } else if (session.index != state.index) {
            music.jump(session.index, position ?: state.positionMs, Cause.SESSION)
        } else if (position != null) {
            music.seek(position, Cause.SESSION)
        }
        handover = handover.copy(context = session.context, shuffle = session.shuffle)
        if (music.repeat != session.repeat) music.setRepeat(session.repeat)
        if (session.isPlaying != music.state.playing) {
            if (session.isPlaying) music.play(Cause.SESSION) else music.pause(Cause.SESSION)
        }
    }

    private suspend fun load(session: Session): List<Entry> {
        val answer = api.queue()
        val entries = music.entries.associateBy(Entry::id).toMutableMap()
        for (missing in answer.queue.filterNot(entries::containsKey).distinct().chunked(MAX_IDS)) {
            for (entry in api.tracks(missing)) entries[entry.id] = entry
        }
        handover = handover.copy(originalQueue = answer.originalQueue, queued = answer.queued)
        if (answer.queueRevision != session.queueRevision) throw IOException("The queue changed while it was loading")
        // A track the server no longer knows keeps its place, so that the index still fits.
        return answer.queue.map { entries[it] ?: Entry(it, "", "–", "–", ready = false) }
    }

    companion object {
        /** The server gives a playing device up after 45 s without a report. */
        const val REPORT_MS = 10_000L
        const val RELEASE_MS = 600_000L

        /** Smaller differences are not worth an audible jump. */
        private const val MIN_JUMP_MS = 1000L
        private const val MAX_IDS = 500
        private val RECONNECT_MS = longArrayOf(1000, 2000, 5000, 10_000, 15_000)
    }
}
