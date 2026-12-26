package app.homejam.player

import app.homejam.net.AliveAnswer
import app.homejam.net.ApiException
import app.homejam.net.ApiJson
import app.homejam.net.Connectivity
import app.homejam.net.Page
import app.homejam.net.PlayerContext
import app.homejam.net.PlayerQueue
import app.homejam.net.PlayerSession
import app.homejam.net.Repeat
import app.homejam.net.Target
import app.homejam.net.Track
import app.homejam.net.Transport
import app.homejam.net.escaped
import app.homejam.net.get
import app.homejam.net.isTemporary
import app.homejam.net.request
import app.homejam.party.PartySync
import java.io.IOException
import kotlin.math.abs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put

/** The copy of the session on this device, for starts without a connection. */
@Serializable
data class LocalSession(
    val queue: List<Track> = emptyList(),
    val originalQueue: List<Track>? = null,
    val queued: List<Int> = emptyList(),
    val index: Int = -1,
    val context: PlayerContext = PlayerContext(),
    val positionMs: Long = 0,
    val shuffle: Boolean = false,
    val repeat: Repeat = Repeat.OFF,
    /** Revision of the server this copy goes back to. */
    val revision: Long = -1,
    val changedOffline: Boolean = false,
    val smartShuffle: Boolean = false,
)

/**
 * Connection between the player and the session on the server, port of `frontend/src/player/session.ts`. Every action runs at
 * once on the copy in [PlayerModel]; this class sends what changed, one request at a time, and applies what other devices
 * did. Main thread only.
 */
class PlayerSync(
    val model: PlayerModel,
    private val transport: Transport,
    private val clientId: String,
    private val connectivity: Connectivity,
    private val scope: CoroutineScope,
    /** Goes on while the device sleeps. */
    private val clock: () -> Long,
    private val local: LocalSession? = null,
    /** Whether a track can be played without a connection. */
    private val isDownloaded: (Track) -> Boolean = { false },
    private val onNotice: (PlayerNotice) -> Unit = {},
    private val save: (LocalSession) -> Unit = {},
    /** The same after every start of the app, unlike [clientId]. */
    private val deviceId: String? = null,
) {
    private class Action(val automatic: Boolean, val run: (PlayState, QueueRules) -> PlayState)

    /** What the server knows; `state` is null when only its revision is known, then everything is sent. */
    private class Base(
        val session: PlayerSession?,
        val revision: Long,
        /** Of `session`; null when the queue has to be loaded again. */
        val queueRevision: Long? = null,
        val state: PlayState? = null,
    ) {
        val positionRevision: Long get() = session?.positionRevision ?: -1

        fun with(revision: Long = this.revision, queueRevision: Long? = this.queueRevision, state: PlayState? = this.state) =
            Base(session, revision, queueRevision, state)
    }

    private enum class Phase {
        /** The session was not loaded yet; actions wait for it. */
        STARTING,

        /** Every action is sent. */
        SYNCED,

        /** Contact was lost; the player goes its own way until the next session arrives. */
        OFFLINE,
    }

    private var started = false

    /** The party that takes the actions while the own session waits. */
    private var party: PartySync? = null
    private val held: Boolean get() = party != null

    /** The offline mode is about to begin: what the server says from now on is too late. */
    private var parting = false
    private var phase = Phase.STARTING
    private var base: Base? = null

    /** Whether this app is the active device of the session. */
    var active = false
        private set
    private var pending: List<Action> = emptyList()

    /** A pending action moved the position on purpose. */
    private var positionSet = false
    private var dirty = false
    private var incoming: PlayerSession? = null
    private var needsLoad = false
    private var pumping = false
    private var transferring = false
    private var reporting = false
    private var reportAgain = false
    private var lastActionAt = clock()
    private var anchorMs = 0L
    private var anchorAt = clock()
    private var volumeSetAt = clock() - VOLUME_ECHO_MS
    private var volumeJob: Job? = null
    private var retryJob: Job? = null
    private var syncJob: Job? = null
    private var jobs: List<Job> = emptyList()
    private var noticeKey: String? = null

    /** The last device that played as far as this app knows. Unlike [active] it outlasts the sleep of the app. */
    private var lastActive: Target? = null

    /** The newest state that arrived, applied or not. */
    private var epoch: String? = null
    private var seq = -1L
    private val pastEpochs = mutableSetOf<String>()

    /** With [streamed] the event stream delivers the first session. */
    fun start(streamed: Boolean) {
        started = true
        if (streamed && connectivity.online) {
            syncJob = scope.launch {
                delay(SYNC_WAIT_MS)
                syncJob = null
                load()
            }
        } else {
            needsLoad = true
        }
        jobs = listOf(
            scope.launch {
                while (true) {
                    delay(REPORT_MS)
                    if (active && model.isPlaying) report()
                    saveLocal()
                }
            },
            scope.launch {
                while (true) {
                    delay(TICK_MS)
                    tick()
                }
            },
        )
        connectivity.onChange { online ->
            if (!started) return@onChange
            parting = false
            if (online || syncJob != null || phase == Phase.STARTING) load() else goOffline()
        }
        pump()
    }

    fun stop() {
        started = false
        for (job in jobs + listOfNotNull(volumeJob, retryJob, syncJob)) job.cancel()
        jobs = emptyList()
        model.reset()
    }

    /** Get the session again. */
    fun load() {
        if (!started || held) return
        stopWaiting()
        needsLoad = true
        pump()
    }

    private fun stopWaiting() {
        syncJob?.cancel()
        syncJob = null
    }

    /** Remember the newest state; false for one that something newer has overtaken. */
    private fun note(session: PlayerSession): Boolean {
        if (session.epoch != epoch) {
            if (session.epoch in pastEpochs) return false
            epoch?.let(pastEpochs::add)
            epoch = session.epoch
        } else if (session.seq < seq) {
            return false
        }
        seq = session.seq
        return true
    }

    /** Whether this app has seen what the server knows. A running request brings its own answer. */
    fun isCurrent(answer: AliveAnswer): Boolean =
        !started || held || pumping || transferring || reporting || (answer.epoch == epoch && seq >= answer.seq)

    /** A session from an event or an answer. */
    fun receive(session: PlayerSession) {
        if (!started || held || parting || !note(session)) return
        stopWaiting()
        // Now and not when it is applied: the next session may replace this one before.
        showNotice(session)
        incoming = session
        pump()
    }

    /** A party begins, or ends with null. Afterwards the own session is loaded again. */
    fun hold(party: PartySync?) {
        val before = held
        this.party = party
        if (before == held) return
        pending = emptyList()
        positionSet = false
        incoming = null
        active = false
        stopWaiting()
        if (held) return
        base = null
        phase = Phase.STARTING
        model.reset()
        load()
    }

    /**
     * The app stops without playing: the server should not wait for it. When it only goes to sleep it stays in the list of
     * devices.
     */
    suspend fun leave(sleeping: Boolean = false) {
        if (!started || (!held && model.role == PlayerRole.LOCAL && model.isPlaying)) return
        if (!held) {
            phase = Phase.OFFLINE
            active = false
            saveLocal()
        }
        try {
            transport.send("POST", "/api/player/leave", mine { put("sleeping", sleeping) })
        } catch (_: IOException) {
            // The server notices by itself.
        }
    }

    /**
     * The user switches the offline mode on. The server gives this device up at once instead of after 45 s without a sign,
     * and this app remembers that state, so that what is heard until it comes back counts as its successor.
     */
    suspend fun part() {
        if (!started || held || parting || phase != Phase.SYNCED) return
        report()
        parting = true
        goOffline()
        try {
            transport.send("POST", "/api/player/leave", mine())
            val session: PlayerSession = transport.get("/api/player")
            if (!parting || session.active != null) return
            base = base?.with(revision = session.revision)
            saveLocal()
        } catch (_: IOException) {
            // The server notices by itself.
        }
    }

    // --- actions of the user -------------------------------------------------------------------------------

    /** In a party a tap must not take the queue away from everybody: the song joins it. */
    fun playContext(tracks: List<Track>, index: Int = 0, context: PlayerContext = PlayerContext()) {
        party?.let { party -> return tracks.getOrNull(index)?.let { party.add(listOf(it)) } ?: Unit }
        record { state, rules -> rules.playContext(state, tracks, index, context) }
    }

    /**
     * "Play" of a whole list. The track is chosen here and not in the recorded action, which may run again on a newer session
     * and must not change to another track then.
     */
    fun playAll(tracks: List<Track>, context: PlayerContext) =
        playContext(tracks, if (held) 0 else rules.firstOf(model.state, tracks), context)

    /** The songs that follow have to be asked for in a second request, see `Account.startRadio`. A party has no radio. */
    fun startRadio(track: Track) {
        if (!held) record { state, rules -> rules.startRadio(state, track) }
    }

    fun playNext(tracks: List<Track>) {
        party?.let { return it.add(tracks, atFront = true) }
        record { state, rules -> rules.playNext(state, tracks) }
    }

    fun addToQueue(tracks: List<Track>) {
        party?.let { return it.add(tracks) }
        record { state, rules -> rules.addToQueue(state, tracks) }
    }

    fun setShuffle(mode: ShuffleMode) {
        party?.let { return it.setShuffle(mode != ShuffleMode.OFF) }
        record { state, rules -> rules.setShuffle(state, mode) }
    }

    /** A suggestion of the smart shuffle was added to [list]. */
    fun acceptSuggestion(trackId: Long, list: PlayerContext) {
        if (!held) record { state, rules -> rules.acceptSuggestion(state, trackId, list) }
    }

    fun setRepeat(repeat: Repeat) {
        party?.let { return it.setRepeat(repeat) }
        record { state, _ -> state.copy(repeat = repeat) }
    }

    fun move(from: Int, to: Int) {
        party?.let { return it.move(from, to) }
        record { state, rules -> rules.move(state, from, to) }
    }

    fun remove(index: Int) {
        party?.let { return it.remove(index) }
        record { state, rules -> rules.remove(state, index) }
    }

    fun clearUpcoming(part: QueueRules.Part = QueueRules.Part.ALL) {
        party?.let { return it.clear(part) }
        record { state, rules -> rules.clearUpcoming(state, part) }
    }

    fun jump(index: Int) {
        party?.let { return it.jump(index) }
        record { state, rules -> rules.jump(state, index) }
    }

    fun play() {
        party?.let { return it.play() }
        record { state, rules -> rules.play(state) }
    }

    fun pause() {
        party?.let { return it.pause() }
        record { state, rules -> rules.pause(state) }
    }

    fun toggle() = if (model.isPlaying) pause() else play()

    fun next() {
        party?.let { return it.next() }
        record { state, rules -> rules.next(state) }
    }

    fun previous() {
        party?.let { return it.previous() }
        record { state, rules -> rules.previous(state) }
    }

    /** One track back, also when this one has played for a while: swiping to it means that. */
    fun previousTrack() {
        party?.let { return it.jump(model.index - 1) }
        record { state, rules -> rules.previous(state.copy(positionMs = 0)) }
    }

    fun seek(positionMs: Long) {
        party?.let { return it.seek(positionMs) }
        record { state, rules -> rules.seek(state, positionMs) }
    }

    /** The track played to its end. */
    fun ended() {
        if (!held) record(automatic = true) { state, rules -> rules.ended(state) }
    }

    /** The track cannot be played. */
    fun skipBroken() {
        if (!held) record(automatic = true) { state, rules -> rules.next(state) }
    }

    /** Where the queue goes on after the current track. */
    val nextIndex: Int?
        get() = rules.nextIndex(PlayState(queue = model.queue, index = model.index, repeat = model.repeat))
    val nextTrack: Track? get() = nextIndex?.let(model.queue::getOrNull)

    fun isPlayable(track: Track): Boolean = track.isReady && (connectivity.online || isDownloaded(track))

    private val rules: QueueRules get() = QueueRules(connectivity.online, ::isPlayable)

    private fun record(automatic: Boolean = false, run: (PlayState, QueueRules) -> PlayState) {
        val action = Action(automatic, run)
        if (!perform(action)) return
        if (!automatic) lastActionAt = clock()
        if (phase == Phase.OFFLINE) {
            setDirty(true)
            return
        }
        pending = pending + action
        pump()
    }

    /** Apply the action to the player; false when it changed nothing the session knows. */
    private fun perform(action: Action): Boolean {
        val before = model.state
        val after = action.run(before, rules)
        if (after == before) return false
        val sameTrack = before.current?.id == after.current?.id
        val moved = after.seeks != before.seeks || after.index != before.index || !sameTrack
        if (moved) positionSet = true
        if (moved || before.isPlaying != after.isPlaying) setAnchor(after.positionMs)
        if (!sameTrack) model.durationMs = after.current?.durationMs ?: 0
        if (moved) model.waitingForNetwork = false
        model.state = after
        model.changed()
        return true
    }

    /** Move the music to another device, or here. */
    suspend fun transfer(kind: String, id: String) {
        if (transferring) return
        transferring = true
        if (kind == "client" && id == clientId && model.role == PlayerRole.REMOTE) {
            // The sound starts while the server still answers.
            model.role = PlayerRole.LOCAL
            jumpTo(model.positionMs)
        }
        try {
            val session: PlayerSession = transport.request("POST", "/api/player/transfer", mine {
                put("kind", kind)
                put("id", id)
            })
            lastActionAt = clock()
            incoming = null
            receive(session)
        } catch (e: IOException) {
            needsLoad = true
            throw e
        } finally {
            transferring = false
            pump()
        }
    }

    suspend fun transferHere() = transfer("client", clientId)

    /** Another device wants the music to play here. */
    suspend fun acceptTransfer(transferId: String) {
        if (!started || held) return
        try {
            receive(transport.request("POST", "/api/player/transfer/${escaped(transferId)}/accept"))
        } catch (_: IOException) {
            // Too late or no connection: the music stays where it is and the server tells everyone.
        }
    }

    /** Set the volume of the device that plays. */
    fun setVolume(volume: Float) {
        volumeSetAt = clock()
        val remote = model.role == PlayerRole.REMOTE
        if (remote) {
            val target = model.target?.takeIf { it.volume != null } ?: return
            model.target = target.copy(volume = volume)
        } else {
            model.volume = volume
            model.changed()
        }
        if (volumeJob != null) return
        volumeJob = scope.launch {
            delay(VOLUME_PAUSE_MS)
            volumeJob = null
            if (model.role != PlayerRole.REMOTE) {
                if (active) report()
                return@launch
            }
            val wanted = model.target?.volume ?: return@launch
            try {
                transport.send("PUT", "/api/player/volume", buildJsonObject { put("volume", wanted) })
            } catch (_: IOException) {
                load()
            }
        }
    }

    /** `player_volume`: another device or the speaker itself changed the volume of the active device. */
    fun receiveVolume(volume: Float?, seq: Long?) {
        this.seq = maxOf(this.seq, seq ?: this.seq)
        if (active) {
            if (volume == null) return
            model.volume = volume
            model.changed()
        } else if (clock() - volumeSetAt > VOLUME_ECHO_MS) {
            model.target = model.target?.copy(volume = volume)
        }
    }

    // --- what the player reports ---------------------------------------------------------------------------

    fun setPosition(positionMs: Long, durationMs: Long) {
        if (model.role != PlayerRole.LOCAL) return
        model.positionMs = positionMs
        if (durationMs > 0) model.durationMs = durationMs
    }

    fun setWaiting(waiting: Boolean) {
        model.waitingForNetwork = waiting
    }

    fun tracksFailed() {
        pause()
        onNotice(PlayerNotice("tracks_failed"))
    }

    /** The offline mode is on, and neither this track nor one after it is on the device. */
    fun notDownloaded() {
        pause()
        onNotice(PlayerNotice("not_downloaded"))
    }

    /** Tell the server where the sound is. The answer repairs events that were missed. */
    suspend fun report() {
        if (reporting) {
            reportAgain = true
            return
        }
        reporting = true
        try {
            do {
                reportAgain = false
                sendReport()
            } while (reportAgain)
        } finally {
            reporting = false
        }
    }

    private suspend fun sendReport() {
        val base = base
        if (!active || phase != Phase.SYNCED || held || base == null) return
        try {
            receive(transport.request("POST", "/api/player/progress", mine {
                put("position_revision", base.positionRevision)
                put("position_ms", model.positionMs)
                if (model.durationMs > 0) put("duration_ms", model.durationMs) else put("duration_ms", JsonNull)
                put("is_playing", model.isPlaying && !model.waitingForNetwork)
                put("volume", model.volume)
            }))
        } catch (e: IOException) {
            if (e is ApiException && e.code == "not_active") {
                goOffline()
                load()
            }
        }
    }

    private fun setAnchor(positionMs: Long) {
        anchorMs = positionMs
        anchorAt = clock()
    }

    /** While another device plays, the position shown here runs on by itself. */
    private fun tick() {
        if (model.role != PlayerRole.REMOTE || !model.isPlaying) return
        val position = anchorMs + clock() - anchorAt
        model.positionMs = if (model.durationMs > 0) minOf(position, model.durationMs) else position
    }

    // --- synchronization -----------------------------------------------------------------------------------

    private fun pump() {
        if (pumping || transferring || held || parting) return
        pumping = true
        scope.launch {
            try {
                while (started && !transferring && !held && !parting) {
                    val session = incoming
                    if (needsLoad) {
                        needsLoad = false
                        val loaded: PlayerSession = transport.get("/api/player")
                        // An event may have overtaken this answer.
                        if (note(loaded)) incoming = loaded
                    } else if (session != null && (phase != Phase.SYNCED || pending.isEmpty())) {
                        incoming = null
                        handle(session)
                    } else if (pending.isNotEmpty() && phase == Phase.SYNCED) {
                        sendPending()
                    } else {
                        break
                    }
                }
            } catch (e: IOException) {
                contactLost(e)
            } finally {
                pumping = false
            }
            // A party that ended meanwhile left something to load.
            if (started && !held && needsLoad) pump()
        }
    }

    private fun contactLost(error: IOException) {
        if (!started || held) return
        if (pending.isNotEmpty()) {
            pending = emptyList()
            setDirty(true)
        }
        if (phase == Phase.STARTING) restore()
        goOffline()
        if ((error as? ApiException)?.status == 401) return
        if (error !is ApiException) scope.launch { connectivity.check() }
        if (retryJob != null) return
        retryJob = scope.launch {
            delay(RETRY_MS)
            retryJob = null
            if (phase == Phase.OFFLINE && connectivity.online) load()
        }
    }

    /** Show the copy of the last session, paused. */
    private fun restore() {
        if (local == null || model.queue.isNotEmpty()) return
        val state = PlayState(
            local.queue, local.originalQueue, local.queued, local.index, local.context, false, local.positionMs,
            local.shuffle, local.repeat, model.seeks + 1, local.smartShuffle,
        )
        model.state = state
        model.durationMs = state.current?.durationMs ?: 0
        model.changed()
    }

    /** Without the server this app only plays for itself. A remote control keeps what it showed, paused. */
    private fun goOffline() {
        if (!started || held) return
        if (phase == Phase.STARTING && base == null) {
            base = Base(null, local?.revision ?: -1)
            if (local?.changedOffline == true) dirty = true
        }
        phase = Phase.OFFLINE
        if (pending.isNotEmpty()) {
            pending = emptyList()
            setDirty(true)
        }
        if (model.role == PlayerRole.REMOTE) {
            model.role = PlayerRole.LOCAL
            model.target = null
            model.state = model.state.copy(isPlaying = false, seeks = model.seeks + 1)
            base = base?.let { it.with(state = it.state?.copy(isPlaying = false)) }
            model.changed()
        }
        model.pendingTarget = null
    }

    private fun setDirty(value: Boolean) {
        dirty = value
        saveLocal()
    }

    /** Remember the session for a start without a connection. */
    fun saveLocal() {
        val base = base
        if (!started || held || phase == Phase.STARTING || base == null) return
        val state = model.state
        save(
            LocalSession(
                state.queue, state.originalQueue, state.queued, state.index, state.context, state.positionMs, state.shuffle,
                state.repeat, base.revision, dirty, state.smartShuffle,
            ),
        )
    }

    private fun isMe(session: PlayerSession) = session.active?.kind == "client" && session.active.id == clientId

    private suspend fun handle(session: PlayerSession) {
        // An answer that was adopted meanwhile may be newer.
        val known = base?.session
        if (known != null && phase == Phase.SYNCED && session.epoch == known.epoch && session.seq < known.seq) return
        if (phase == Phase.STARTING) return begin(session)
        val playing = model.role == PlayerRole.LOCAL && model.isPlaying
        if (phase == Phase.SYNCED) {
            // Playing although nobody is active: the server restarted or missed the reports.
            if (playing && session.active == null) claim() else apply(session)
            return
        }
        val me = isMe(session)
        val same = session.revision == base?.revision
        when {
            playing && (!me || (dirty && !same)) -> claim()
            dirty && same && (me || session.active == null) -> sendOfflineChanges(session)
            else -> apply(session)
        }
    }

    /** The first session after opening the app. */
    private suspend fun begin(session: PlayerSession) {
        if (pending.isNotEmpty()) {
            // Tapped before the session was known: do it on the active device.
            rebase(session, emptyList())
            return
        }
        if (local?.changedOffline == true && local.revision == session.revision && session.active == null) {
            restore()
            sendOfflineChanges(session)
            return
        }
        apply(session)
    }

    private suspend fun sendOfflineChanges(session: PlayerSession) {
        val before = base
        base = if (phase == Phase.STARTING || before == null) Base(session, session.revision) else before.with(revision = session.revision)
        active = isMe(session)
        phase = Phase.SYNCED
        positionSet = true
        try {
            patch(automatic = false)
        } catch (e: ApiException) {
            if (e.isTemporary) throw e
            needsLoad = true // Someone else was faster: their session wins.
        }
        setDirty(false)
    }

    private suspend fun sendPending() {
        val batch = pending
        pending = emptyList()
        val automatic = batch.all(Action::automatic)
        try {
            patch(automatic)
        } catch (e: IOException) {
            when {
                e is ApiException && e.code == "player_conflict" -> {
                    val session: PlayerSession = transport.get("/api/player")
                    val moved = session.positionRevision != base?.positionRevision
                    rebase(session, if (automatic && moved) emptyList() else batch)
                }
                e is ApiException && e.code == "not_active" -> {
                    goOffline()
                    needsLoad = true
                }
                // Refused: show what the server has.
                e is ApiException && !e.isTemporary && e.status >= 400 -> apply(transport.get("/api/player"))
                else -> {
                    pending = batch + pending
                    throw e
                }
            }
        }
    }

    /** What the server does not know yet. */
    private fun changes(before: PlayState?, state: PlayState, positionMs: Long?): JsonObject = buildJsonObject {
        if (before == null || ids(before.queue) != ids(state.queue) || before.queued != state.queued) {
            put("queue", array(ids(state.queue)))
            put("queued", JsonArray(state.queued.map(::JsonPrimitive)))
            put("index", state.index)
        }
        if (before == null || before.originalQueue?.let(::ids) != state.originalQueue?.let(::ids)) {
            put("original_queue", state.originalQueue?.let { array(ids(it)) } ?: JsonNull)
        }
        if (before?.index != state.index) put("index", state.index)
        if (before?.context != state.context) put("context", ApiJson.encodeToJsonElement(state.context))
        if (before?.shuffle != state.shuffle) put("shuffle", state.shuffle)
        if (before?.smartShuffle != state.smartShuffle) put("smart_shuffle", state.smartShuffle)
        if (before?.repeat != state.repeat) put("repeat", ApiJson.encodeToJsonElement(state.repeat))
        if (before?.isPlaying != state.isPlaying) put("is_playing", state.isPlaying)
        if (positionMs != null) put("position_ms", positionMs)
    }

    private fun ids(tracks: List<Track>) = tracks.map(Track::id)

    private fun array(ids: List<Long>) = JsonArray(ids.map(::JsonPrimitive))

    private fun mine(build: JsonObjectBuilder.() -> Unit = {}) = buildJsonObject {
        put("client_id", clientId)
        build()
    }

    /** Send the difference between the player and what the server knows. */
    private suspend fun patch(automatic: Boolean) {
        val base = base ?: return
        val state = model.state
        val changes = changes(base.state, state, if (positionSet) state.positionMs else null)
        positionSet = false
        if (changes.isEmpty()) return
        val session: PlayerSession = transport.request("PATCH", "/api/player", mine {
            put("base_revision", base.revision)
            put("automatic", automatic)
            put("changes", changes)
        })
        if (session.revision != base.revision + 1) {
            // The server dropped deleted tracks or put a shuffled list in a better order: the result is not what was sent.
            // What the user does until that queue is here has to run on it.
            this.base = Base(session, session.revision, null, state)
            rebase(session, emptyList())
            return
        }
        adopt(state, session)
    }

    /** The server now has exactly [state]. */
    private fun adopt(state: PlayState, session: PlayerSession) {
        if (held) return
        note(session)
        val wasMe = active
        base = Base(session, session.revision, session.queueRevision, state)
        active = isMe(session)
        phase = Phase.SYNCED
        showNotice(session)
        val role = if (session.active != null && !active) PlayerRole.REMOTE else PlayerRole.LOCAL
        val cameBack = role == PlayerRole.LOCAL && model.role == PlayerRole.REMOTE
        model.target = session.active
        model.pendingTarget = session.pending
        if (role == PlayerRole.REMOTE) model.durationMs = session.durationMs ?: 0
        model.role = role
        // The other device was gone, so "play" plays here.
        if (cameBack) jumpTo(model.positionMs) else model.changed()
        setDirty(false)
        if (active && (state.isPlaying || !wasMe)) scope.launch { report() }
    }

    private fun jumpTo(positionMs: Long) {
        model.state = model.state.copy(positionMs = positionMs, seeks = model.seeks + 1)
        model.changed()
    }

    /** Load what others changed and repeat the user's actions once on top of it. */
    private suspend fun rebase(session: PlayerSession, batch: List<Action>) {
        val waiting = pending
        pending = emptyList()
        positionSet = false
        val applied = apply(session, force = true)
        val actions = batch + waiting + pending
        pending = if (applied) emptyList() else actions
        if (!applied || actions.isEmpty()) return
        for (action in actions) perform(action)
        try {
            patch(actions.all(Action::automatic))
        } catch (e: IOException) {
            if (!e.isTemporary) {
                needsLoad = true
            } else {
                pending = actions + pending
                throw e
            }
        }
    }

    private suspend fun claim() {
        val state = model.state
        pending = emptyList()
        positionSet = false
        val session: PlayerSession = transport.request("POST", "/api/player/claim", mine {
            put("action_age_ms", maxOf(0, clock() - lastActionAt))
            put("is_playing", state.isPlaying)
            put("position_ms", state.positionMs)
            put("state", buildJsonObject {
                put("queue", array(ids(state.queue)))
                put("original_queue", state.originalQueue?.let { array(ids(it)) } ?: JsonNull)
                put("queued", JsonArray(state.queued.map(::JsonPrimitive)))
                put("index", state.index)
                put("context", ApiJson.encodeToJsonElement(state.context))
                put("shuffle", state.shuffle)
                put("smart_shuffle", state.smartShuffle)
                put("repeat", ApiJson.encodeToJsonElement(state.repeat))
            })
        })
        if (isMe(session) && session.revision == session.positionRevision) {
            adopt(state, session)
            return
        }
        base = base?.with(queueRevision = null)
        apply(session, force = true)
    }

    private class Queues(val queue: List<Track>, val original: List<Track>?, val queued: List<Int>)

    /** Make the player show [session]. False when newer news arrived while its queue was loading. */
    private suspend fun apply(session: PlayerSession, force: Boolean = false): Boolean {
        if (held) return false
        note(session)
        val me = isMe(session)
        val role = if (session.active != null && !me) PlayerRole.REMOTE else PlayerRole.LOCAL
        if (role == PlayerRole.REMOTE && model.role == PlayerRole.LOCAL) {
            // Be silent at once, the queue may take a moment to load.
            model.role = role
            model.target = session.active
            model.changed()
        }
        var queues: Queues? = null
        if (base?.queueRevision == null || session.queueRevision != base?.queueRevision) {
            queues = loadQueue(session)
            if (!started || held) return false
            if (queues == null) {
                needsLoad = true
                return false
            }
            // Tapped while the queue was loading: that action belongs on top of this session.
            if (!force && pending.isNotEmpty()) {
                incoming = incoming ?: session
                return false
            }
        }

        val old = model.state
        val wasRemote = model.role == PlayerRole.REMOTE
        var state = old.copy(
            queue = queues?.queue ?: old.queue,
            originalQueue = if (queues != null) queues.original else old.originalQueue,
            queued = queues?.queued ?: old.queued,
            index = session.index,
            context = session.context,
            shuffle = session.shuffle,
            smartShuffle = session.smartShuffle,
            repeat = session.repeat,
            isPlaying = session.isPlaying,
        )
        val sameTrack = state.current != null && state.current?.id == old.current?.id
        val jumped = wasRemote || !active || session.positionRevision != base?.positionRevision || !sameTrack
        val seek = jumped && role == PlayerRole.LOCAL &&
            (wasRemote || !sameTrack || abs(session.positionMs - state.positionMs) > MIN_JUMP_MS)
        val becameActive = me && !active
        var target = session.active
        val shown = model.target
        if (target != null && shown?.id == target.id && clock() - volumeSetAt < VOLUME_ECHO_MS) {
            target = target.copy(volume = shown.volume)
        }

        phase = Phase.SYNCED
        active = me
        positionSet = false
        if (role == PlayerRole.REMOTE || seek) {
            setAnchor(session.positionMs)
            state = state.copy(positionMs = session.positionMs)
        }
        if (seek) state = state.copy(seeks = state.seeks + 1)
        if (role == PlayerRole.REMOTE || !sameTrack) model.durationMs = session.durationMs ?: state.current?.durationMs ?: 0
        if (!sameTrack) model.waitingForNetwork = false
        model.role = role
        model.target = target
        model.pendingTarget = session.pending
        model.state = state
        base = Base(session, session.revision, session.queueRevision, state)
        model.changed()
        showNotice(session)
        setDirty(false)
        if (becameActive) scope.launch { report() }
        return true
    }

    private suspend fun loadQueue(session: PlayerSession): Queues? {
        val answer: PlayerQueue = transport.get("/api/player/queue")
        if (answer.queueRevision != session.queueRevision) return null
        val known = mutableMapOf<Long, Track>()
        val here = model.state
        for (track in local?.queue.orEmpty() + here.originalQueue.orEmpty() + here.queue) known[track.id] = track
        val missing = (answer.queue + answer.originalQueue.orEmpty()).distinct().filterNot(known::containsKey)
        for (ids in missing.chunked(MAX_IDS)) {
            val page: Page<Track> = transport.get("/api/tracks?ids=${ids.joinToString(",")}")
            for (track in page.items) known[track.id] = track
        }
        fun find(id: Long) = known[id] ?: Track.placeholder(id)
        return Queues(answer.queue.map(::find), answer.originalQueue?.map(::find), answer.queued)
    }

    private fun showNotice(session: PlayerSession) {
        session.active?.let { lastActive = it }
        val first = noticeKey == null
        val key = "${session.notice}:${session.revision}"
        if (key == noticeKey) return
        noticeKey = key
        // Older than this start of the app.
        val code = session.notice
        if (code == "target_lost" && lostMyself(session)) return
        if (!first && code != null) onNotice(PlayerNotice(code, session.noticeName))
    }

    /** The lost device is this one, and it is back; perhaps as a new process with another [clientId]. */
    private fun lostMyself(session: PlayerSession): Boolean {
        val last = lastActive ?: return false
        if (last.kind != "client" || last.name != session.noticeName) return false
        return last.id == clientId || (deviceId != null && last.deviceId == deviceId)
    }

    companion object {
        /** The server gives a playing device up after 45 s without a report. */
        const val REPORT_MS = 10_000L
        const val RETRY_MS = 5000L

        /** The event stream brings the session at the start; after this time it is loaded instead. */
        const val SYNC_WAIT_MS = 2000L
        private const val TICK_MS = 500L

        /** Smaller differences are not worth an audible jump. */
        private const val MIN_JUMP_MS = 400L
        const val VOLUME_ECHO_MS = 1000L
        private const val VOLUME_PAUSE_MS = 200L
        private const val MAX_IDS = 500
    }
}
