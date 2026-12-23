package app.betterspotify.party

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.betterspotify.net.AliveAnswer
import app.betterspotify.net.Party
import app.betterspotify.net.PartyEntry
import app.betterspotify.net.PartyInvitation
import app.betterspotify.net.PartyQueue
import app.betterspotify.net.PartySpeaker
import app.betterspotify.net.PartyView
import app.betterspotify.net.Repeat
import app.betterspotify.net.Track
import app.betterspotify.net.Transport
import app.betterspotify.net.escaped
import app.betterspotify.net.get
import app.betterspotify.net.request
import app.betterspotify.player.PlayState
import app.betterspotify.player.PlayerModel
import app.betterspotify.player.PlayerRole
import app.betterspotify.player.PlayerSync
import app.betterspotify.player.QueueRules
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

sealed interface PartyMessage {
    data class Added(val title: String) : PartyMessage
    data class AddedMany(val count: Int) : PartyMessage
    data object NotAdded : PartyMessage
    data object Ended : PartyMessage
    data class Failed(val error: IOException) : PartyMessage
}

/**
 * A party: several users share one queue, and any of their devices can play it at the same time. Port of
 * `frontend/src/party/sync.ts`; the rules are in `docs/architecture.md`, section 5. While the user is in a party the player shows
 * it with the role `PARTY`, its actions become commands, and the own session waits. Main thread only.
 */
class PartySync(
    private val model: PlayerModel,
    private val session: PlayerSync,
    private val transport: Transport,
    private val clientId: String,
    private val scope: CoroutineScope,
    /** Goes on while the device sleeps. */
    private val clock: () -> Long,
    private val onMessage: (PartyMessage) -> Unit = {},
) {
    var view by mutableStateOf<PartyView?>(null)
        private set

    /** The queue with the names of those who added something; the same order as in the player. */
    var entries by mutableStateOf(emptyList<PartyEntry>())
        private set

    /** Whether this app is one of the speakers. */
    var speaking by mutableStateOf(false)
        private set

    val party: Party? get() = view?.party
    val invitations: List<PartyInvitation> get() = view?.invitations.orEmpty()

    /** When [party] arrived, on [clock]. */
    var receivedAt = 0L
        private set

    private var epoch: String? = null
    private var seq = -1L
    private val pastEpochs = mutableSetOf<String>()
    private var queueRevision: Long? = null
    private var loadingQueue = false

    /** The user leaves on purpose and needs no message. */
    private var leaving = false
    private var anchorMs = 0.0
    private var anchorAt = 0L
    private var ticker: Job? = null
    private var volumeJob: Job? = null
    private var volumeSetAt = Long.MIN_VALUE / 2

    fun stop() {
        volumeJob?.cancel()
        if (party != null) exit()
        view = null
        epoch = null
        seq = -1
        pastEpochs.clear()
    }

    /** Whether this app has seen what the server knows. */
    fun isCurrent(answer: AliveAnswer): Boolean =
        answer.partySeq == null || (answer.epoch == epoch && seq >= answer.partySeq)

    /** The state from an event or an answer. */
    fun receive(new: PartyView) {
        if (new.epoch != epoch) {
            if (new.epoch in pastEpochs) return
            epoch?.let(pastEpochs::add)
            epoch = new.epoch
        } else if (new.seq < seq) {
            return
        }
        seq = new.seq
        val before = party
        view = new
        val party = new.party
        if (party == null) {
            if (before == null) return
            exit()
            if (!leaving) onMessage(PartyMessage.Ended)
            return
        }
        if (before?.id != party.id) enter()
        receivedAt = clock()
        anchorMs = party.startAtMs?.let { party.nowMs - it } ?: party.positionMs.toDouble()
        anchorAt = receivedAt
        if (party.queueRevision != queueRevision) loadQueue()
        show(party)
    }

    private fun enter() {
        session.hold(this)
        queueRevision = null
        entries = emptyList()
        model.state = PlayState(seeks = model.seeks + 1)
        model.durationMs = 0
        model.role = PlayerRole.PARTY
        model.target = null
        model.pendingTarget = null
        model.waitingForNetwork = false
        ticker?.cancel()
        ticker = scope.launch {
            while (true) {
                delay(TICK_MS)
                if (model.isPlaying) model.positionMs = position()
            }
        }
    }

    private fun exit() {
        ticker?.cancel()
        ticker = null
        speaking = false
        queueRevision = null
        entries = emptyList()
        session.hold(null)
    }

    private fun loadQueue() {
        if (loadingQueue) return
        loadingQueue = true
        scope.launch {
            try {
                // When it is not reachable, the next event or the state after connecting again tries it once more.
                while (true) {
                    val wanted = party ?: return@launch
                    if (wanted.queueRevision == queueRevision) return@launch
                    val answer: PartyQueue = transport.get("/api/party/queue")
                    val now = party
                    if (now == null || now.id != wanted.id) return@launch
                    queueRevision = answer.queueRevision
                    entries = answer.entries
                    show(now)
                    // Newer than the last event: that one is on its way.
                    if (answer.queueRevision > now.queueRevision) return@launch
                }
            } catch (_: IOException) {
                // See above.
            } finally {
                loadingQueue = false
            }
        }
    }

    /** Make the player follow the party. */
    private fun show(party: Party) {
        model.state = model.state.copy(
            queue = entries.map(PartyEntry::track),
            queued = entries.indices.filter { entries[it].addedBy != null },
            index = entries.indexOfFirst { it.id == party.entryId },
            isPlaying = party.isPlaying,
            shuffle = party.shuffle,
            repeat = party.repeat,
            positionMs = position(),
        )
        model.durationMs = party.durationMs ?: 0
        val mine = party.speakers.find { it.kind == "client" && it.id == clientId }
        speaking = mine != null
        if (mine?.volume != null && clock() - volumeSetAt > PlayerSync.VOLUME_ECHO_MS) model.volume = mine.volume
        model.changed()
    }

    private fun position(): Long {
        val passed = if (party?.isPlaying == true) clock() - anchorAt else 0
        val position = maxOf(0L, anchorMs.toLong() + passed)
        return party?.durationMs?.let { minOf(position, it) } ?: position
    }

    // --- requests ------------------------------------------------------------------------------------------

    suspend fun change(method: String, path: String, body: JsonObject? = null): PartyView {
        val answer: PartyView = transport.request(method, "/api/party$path", body)
        receive(answer)
        return answer
    }

    suspend fun refresh() = receive(transport.get("/api/party"))

    suspend fun start(open: Boolean) {
        change("POST", "", buildJsonObject { put("public", open) })
    }

    /** Leave the party, or end it for everybody. */
    suspend fun leave(forAll: Boolean = false) {
        leaving = true
        try {
            if (forAll) change("DELETE", "") else change("POST", "/leave")
        } finally {
            leaving = false
        }
    }

    suspend fun accept(invitation: PartyInvitation) {
        if (party != null) leave()
        change("POST", "/invitations/${escaped(invitation.partyId)}/accept")
    }

    suspend fun decline(invitation: PartyInvitation) {
        change("POST", "/invitations/${escaped(invitation.partyId)}/decline")
    }

    /** Switch a device on or off as a speaker. */
    suspend fun setSpeaker(kind: String, id: String, on: Boolean) {
        change("PUT", "/speakers", buildJsonObject {
            put("kind", kind)
            put("id", id)
            put("on", on)
        })
    }

    suspend fun setSpeaking(on: Boolean) = setSpeaker("client", clientId, on)

    fun setVolume(speaker: PartySpeaker, volume: Float) {
        if (speaker.kind == "client" && speaker.id == clientId) {
            volumeSetAt = clock()
            model.volume = volume
            model.changed()
        }
        val now = party
        if (now != null) {
            val speakers = now.speakers.map { if (it.kind == speaker.kind && it.id == speaker.id) it.copy(volume = volume) else it }
            view = view?.copy(party = now.copy(speakers = speakers))
        }
        volumeJob?.cancel()
        volumeJob = scope.launch {
            delay(VOLUME_PAUSE_MS)
            try {
                transport.send("PUT", "/api/party/speakers/volume", buildJsonObject {
                    put("kind", speaker.kind)
                    put("id", speaker.id)
                    put("volume", volume)
                })
            } catch (_: IOException) {
                // The next state of the party shows what is right.
            }
        }
    }

    /** Returns how many songs were added, or null when the server refused. */
    private suspend fun send(command: JsonObject): Int? = try {
        change("POST", "/command", buildJsonObject { put("command", command) }).added ?: 0
    } catch (e: IOException) {
        onMessage(PartyMessage.Failed(e))
        // What was shown in advance did not happen.
        queueRevision = null
        try {
            refresh()
        } catch (_: IOException) {
            // The stream brings it later.
        }
        null
    }

    // --- actions of the player -------------------------------------------------------------------------------

    private fun command(type: String, fields: JsonObjectBuilder.() -> Unit = {}) = buildJsonObject {
        put("type", type)
        fields()
    }

    private fun launchCommand(type: String, fields: JsonObjectBuilder.() -> Unit = {}) {
        val command = command(type, fields)
        scope.launch { send(command) }
    }

    /** Two people who skip at once name the same entry and skip one song. */
    private fun onCurrent(type: String, fields: JsonObjectBuilder.() -> Unit = {}) {
        val id = party?.entryId ?: return
        launchCommand(type) {
            put("entry_id", id)
            fields()
        }
    }

    fun add(tracks: List<Track>, atFront: Boolean = false) {
        val ready = tracks.filter(Track::isReady).take(QueueRules.MAX_QUEUE)
        val first = ready.firstOrNull() ?: return
        scope.launch {
            val added = send(command("add") {
                put("track_ids", JsonArray(ready.map { JsonPrimitive(it.id) }))
                put("at_front", atFront)
            }) ?: return@launch
            onMessage(
                when (added) {
                    0 -> PartyMessage.NotAdded
                    1 -> PartyMessage.Added(first.title)
                    else -> PartyMessage.AddedMany(added)
                },
            )
        }
    }

    fun play() {
        val party = party ?: return
        if (party.isPlaying) return
        scope.launch {
            // Nobody would hear it otherwise.
            if (party.speakers.isEmpty()) {
                try {
                    setSpeaking(true)
                } catch (e: IOException) {
                    onMessage(PartyMessage.Failed(e))
                    return@launch
                }
            }
            send(command("play"))
        }
    }

    fun pause() = launchCommand("pause")

    fun next() = onCurrent("next")

    fun previous() = onCurrent("previous")

    fun seek(positionMs: Long) {
        val position = maxOf(0, positionMs)
        anchorMs = position.toDouble()
        anchorAt = clock()
        model.positionMs = position
        onCurrent("seek") { put("position_ms", position) }
    }

    fun jump(index: Int) {
        val id = entries.getOrNull(index)?.id ?: return
        launchCommand("jump") { put("entry_id", id) }
    }

    fun remove(index: Int) {
        val party = party ?: return
        if (index !in entries.indices || index <= model.index) return
        val id = entries[index].id
        entries = entries.filterIndexed { position, _ -> position != index }
        show(party)
        launchCommand("remove") { put("entry_id", id) }
    }

    fun move(from: Int, to: Int) {
        val party = party ?: return
        if (from == to || from !in entries.indices || to !in entries.indices || minOf(from, to) <= model.index) return
        val id = entries[from].id
        val target = entries[to].id
        entries = entries.toMutableList().apply { add(to, removeAt(from)) }
        show(party)
        launchCommand("move") {
            put("entry_id", id)
            put("to_entry_id", target)
        }
    }

    // The commands name the new state, so that two people who press at once do not cancel each other.
    fun setShuffle(on: Boolean) = launchCommand("shuffle") { put("on", on) }

    fun setRepeat(repeat: Repeat) = launchCommand("repeat") { put("mode", repeat.name.lowercase()) }

    /** For everybody in the party; 0 is off. */
    fun setCrossfade(seconds: Int) = launchCommand("crossfade") { put("seconds", seconds) }

    fun clear(part: QueueRules.Part) = launchCommand("clear") { put("part", part.name.lowercase()) }

    /** The music waits and every speaker ticks, so that they can be matched by ear. */
    fun calibrate(on: Boolean) = launchCommand("calibrate") { put("on", on) }

    private companion object {
        const val TICK_MS = 500L
        const val VOLUME_PAUSE_MS = 200L
    }
}
