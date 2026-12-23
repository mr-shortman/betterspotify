package app.betterspotify

import app.betterspotify.net.ApiException
import app.betterspotify.net.AppJson
import app.betterspotify.net.StreamEvent
import app.betterspotify.player.Cause
import app.betterspotify.player.Change
import app.betterspotify.player.Entry
import app.betterspotify.player.Interruption
import app.betterspotify.player.MusicPlayer
import app.betterspotify.player.PlayerState
import app.betterspotify.player.Repeat
import app.betterspotify.session.Alive
import app.betterspotify.session.BackgroundSession
import app.betterspotify.session.Handover
import app.betterspotify.session.Queue
import app.betterspotify.session.Session
import app.betterspotify.session.SessionApi
import app.betterspotify.session.Target
import java.io.IOException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val ME = "me"

private fun entry(id: Long) = Entry(id, "vid$id", "Song $id", "Artist", durationMs = 180_000)

class FakePlayer : MusicPlayer {
    override var state = PlayerState(0, 1, true, 10_000, 180_000)
    override var entries = listOf(entry(1), entry(2), entry(3))
    override var repeat = Repeat.OFF
        private set
    override var volume = 1f
        private set
    override var crossfadeMs = 0L
        private set
    val calls = mutableListOf<String>()
    private val listeners = mutableListOf<(Change) -> Unit>()

    override fun addListener(listener: (Change) -> Unit) {
        listeners += listener
    }

    override fun removeListener(listener: (Change) -> Unit) {
        listeners -= listener
    }

    fun tell(
        cause: Cause,
        next: PlayerState,
        entered: Boolean = false,
        jumped: Boolean = false,
        interruption: Interruption? = null,
    ) {
        state = next
        listeners.toList().forEach { it(Change(cause, next, entered, jumped, interruption = interruption)) }
    }

    override fun setQueue(entries: List<Entry>, index: Int, positionMs: Long?, cause: Cause) {
        calls += "queue ${entries.map(Entry::id)} $index $positionMs"
        this.entries = entries
        tell(cause, state.copy(index = index, trackId = entries.getOrNull(index)?.id, positionMs = positionMs ?: state.positionMs))
    }

    override fun setRepeat(repeat: Repeat) {
        this.repeat = repeat
    }

    override fun setVolume(volume: Float) {
        this.volume = volume
    }

    override fun setCrossfade(crossfadeMs: Long) {
        this.crossfadeMs = crossfadeMs
    }

    override fun jump(index: Int, positionMs: Long, cause: Cause) {
        calls += "jump $index $positionMs"
        tell(cause, state.copy(index = index, trackId = entries[index].id, positionMs = positionMs), entered = true)
    }

    override fun seek(positionMs: Long, cause: Cause) {
        calls += "seek $positionMs"
        tell(cause, state.copy(positionMs = positionMs), jumped = true)
    }

    override fun play(cause: Cause) {
        calls += "play"
        tell(cause, state.copy(playing = true))
    }

    override fun pause(cause: Cause) {
        calls += "pause"
        tell(cause, state.copy(playing = false))
    }
}

/** The rules of the server that matter here. */
private class FakeServer : SessionApi {
    override val clientId = ME
    var session = Session(
        epoch = "e", seq = 1, revision = 5, queueRevision = 3, index = 0, trackId = 1, isPlaying = true,
        positionMs = 10_000, positionRevision = 4, active = Target("client", ME),
    )
    var queue = listOf(1L, 2L, 3L)
    var online = true
    var claimWins = true
    val requests = mutableListOf<String>()
    val bodies = mutableListOf<JsonObject>()
    val events = Channel<StreamEvent>(Channel.UNLIMITED)

    fun change(edit: Session.() -> Session) {
        session = session.edit().let { it.copy(seq = session.seq + 1, revision = session.revision + 1) }
    }

    fun publish() {
        events.trySend(StreamEvent("player", AppJson.encodeToString(Session.serializer(), session)))
    }

    private fun request(name: String) {
        requests += name
        if (!online) throw IOException("offline")
    }

    override suspend fun session(): Session {
        request("session")
        return session
    }

    override suspend fun queue(): Queue {
        request("queue")
        return Queue(session.queueRevision, queue)
    }

    override suspend fun tracks(ids: List<Long>): List<Entry> {
        request("tracks $ids")
        return ids.map(::entry)
    }

    override suspend fun patch(baseRevision: Long, automatic: Boolean, changes: JsonObject): Session {
        request("patch")
        bodies += changes
        if (automatic && session.active?.id != ME) throw ApiException(409, "not_active")
        if (baseRevision != session.revision) throw ApiException(409, "player_conflict")
        change {
            val index = changes["index"]?.jsonPrimitive?.int ?: index
            copy(
                index = index,
                trackId = queue[index],
                isPlaying = changes["is_playing"]?.jsonPrimitive?.content?.toBoolean() ?: isPlaying,
                positionMs = changes["position_ms"]?.jsonPrimitive?.long ?: positionMs,
                positionRevision = if ("index" in changes || "position_ms" in changes) revision + 1 else positionRevision,
                active = active ?: Target("client", ME),
            )
        }
        return session
    }

    override suspend fun progress(
        positionRevision: Long,
        positionMs: Long,
        durationMs: Long,
        playing: Boolean,
        volume: Float,
    ): Session {
        request("progress $positionMs")
        if (session.active?.id != ME) throw ApiException(409, "not_active")
        if (positionRevision == session.positionRevision) session = session.copy(positionMs = positionMs)
        return session
    }

    override suspend fun claim(body: JsonObject): Session {
        request("claim")
        bodies += body
        if (claimWins) {
            val state = body["state"]!!.jsonObject
            val index = state["index"]!!.jsonPrimitive.int
            change { copy(active = Target("client", ME), index = index, trackId = queue[index], isPlaying = true, positionRevision = revision + 1) }
        }
        return session
    }

    override suspend fun transferHere(): Session {
        request("transfer")
        change { copy(active = Target("client", ME), positionRevision = revision + 1) }
        return session
    }

    override suspend fun accept(transferId: String): Session {
        request("accept $transferId")
        change { copy(active = Target("client", ME), positionRevision = revision + 1) }
        return session
    }

    override suspend fun alive(streamId: String): Alive {
        request("alive $streamId")
        return Alive(session.epoch, session.seq)
    }

    override fun events(registration: String): Flow<StreamEvent> = events.receiveAsFlow()
}

@OptIn(ExperimentalCoroutinesApi::class)
class BackgroundSessionTest {
    private val music = FakePlayer()
    private val server = FakeServer()
    private var released = false
    private val clean = Handover(revision = 5, positionRevision = 4, queueRevision = 3, clean = true)

    private fun TestScope.session() =
        BackgroundSession(music, server, backgroundScope, { currentTime }, { released = true })

    private fun test(handover: Handover = clean, body: suspend TestScope.(BackgroundSession) -> Unit) = runTest {
        val session = session()
        session.start(handover, "?client_id=$ME")
        runCurrent()
        body(session)
    }

    private fun PlayerState.at(index: Int) = copy(index = index, trackId = index + 1L, positionMs = 0)

    @Test
    fun `takes over without touching the music and reports it`() = test {
        assertEquals(emptyList<String>(), music.calls)
        assertEquals(listOf("session", "progress 10000"), server.requests)
        server.requests.clear()
        advanceTimeBy(30_100)
        assertEquals(3, server.requests.count { it.startsWith("progress") })
        assertFalse(it.stop())
    }

    @Test
    fun `tells the server about the next track`() = test {
        music.tell(Cause.AUTO, music.state.at(1), entered = true)
        runCurrent()
        assertEquals(1, server.session.index)
        assertTrue(server.session.isPlaying)
        assertEquals(emptyList<String>(), music.calls)
        assertFalse(it.stop())
    }

    @Test
    fun `tells the server about the buttons`() = test {
        music.tell(Cause.USER, music.state.copy(playing = false))
        runCurrent()
        assertFalse(server.session.isPlaying)
        assertEquals(setOf("is_playing"), server.bodies.last().keys)
        music.tell(Cause.USER, music.state.copy(positionMs = 90_000), jumped = true)
        runCurrent()
        assertEquals(90_000L, server.session.positionMs)
        assertEquals(setOf("position_ms"), server.bodies.last().keys)
    }

    @Test
    fun `does what other devices ask for`() = test {
        server.change { copy(isPlaying = false) }
        server.publish()
        runCurrent()
        assertEquals(listOf("pause"), music.calls)
        server.change { copy(isPlaying = true, index = 2, trackId = 3, positionMs = 0, positionRevision = revision + 1) }
        server.publish()
        runCurrent()
        assertEquals(listOf("pause", "jump 2 0", "play"), music.calls)
        assertEquals("nothing goes back", 0, server.requests.count { it == "patch" })
    }

    @Test
    fun `loads a queue that changed elsewhere and plays on`() = test {
        server.queue = listOf(1, 9, 2, 3)
        server.change { copy(queueRevision = revision + 1) }
        server.publish()
        runCurrent()
        assertEquals(listOf("queue [1, 9, 2, 3] 0 null"), music.calls)
        assertTrue("tracks [9]" in server.requests)
    }

    @Test
    fun `is silent when another device takes the music and can bring it back`() = test {
        server.change { copy(active = Target("client", "pc"), positionMs = 50_000) }
        server.publish()
        runCurrent()
        assertEquals(listOf("pause"), music.calls)
        server.requests.clear()
        advanceTimeBy(20_100)
        assertEquals(emptyList<String>(), server.requests)
        music.tell(Cause.USER, music.state.copy(playing = true))
        runCurrent()
        assertTrue("transfer" in server.requests)
        assertEquals(listOf("pause", "seek 50000"), music.calls)
        assertEquals(ME, server.session.active?.id)
    }

    @Test
    fun `plays on without a connection and claims the session afterwards`() = test {
        server.online = false
        music.tell(Cause.AUTO, music.state.at(1), entered = true)
        advanceTimeBy(50_000)
        assertEquals(emptyList<String>(), music.calls)
        assertTrue("unsent", it.stop())

        val again = session()
        again.start(clean, "")
        advanceTimeBy(1000)
        server.online = true
        server.change { copy(active = null, isPlaying = false) }
        advanceTimeBy(10_100)
        assertTrue("claim" in server.requests)
        assertEquals(1, server.session.index)
        assertFalse(again.stop())
    }

    @Test
    fun `claims with what the user queued`() = test(clean.copy(queued = listOf(1))) {
        server.change { copy(active = null, isPlaying = false) }
        server.publish()
        runCurrent()
        assertEquals("[1]", server.bodies.last()["state"]!!.jsonObject["queued"].toString())
    }

    @Test
    fun `claims only once when the server gave the device up`() = test {
        server.change { copy(active = null, isPlaying = false) }
        server.publish()
        music.tell(Cause.AUTO, music.state.at(1), entered = true)
        runCurrent()
        assertEquals(1, server.requests.count { it == "claim" })
        assertEquals(1, server.session.index)
    }

    @Test
    fun `sends what waited for the connection`() = test {
        server.online = false
        music.tell(Cause.AUTO, music.state.at(1), entered = true)
        runCurrent()
        music.tell(Cause.USER, music.state.copy(playing = false))
        runCurrent()
        server.online = true
        advanceTimeBy(10_100)
        assertEquals(1, server.session.index)
        assertFalse(server.session.isPlaying)
        assertFalse(it.stop())
    }

    @Test
    fun `gives way when someone else was faster than the end of the track`() = test {
        server.change { copy(index = 2, trackId = 3, positionMs = 0, positionRevision = revision + 1) }
        music.tell(Cause.AUTO, music.state.at(1), entered = true)
        runCurrent()
        assertEquals(2, music.state.index)
        assertEquals(2, server.session.index)
    }

    @Test
    fun `repeats a press on what someone else changed`() = test {
        server.change { copy(repeat = Repeat.ALL) }
        music.tell(Cause.USER, music.state.copy(playing = false))
        runCurrent()
        assertFalse(server.session.isPlaying)
        assertFalse(music.state.playing)
    }

    @Test
    fun `claims when the page fell asleep in the middle of something`() = test(Handover()) {
        assertTrue("agrees already", "claim" !in server.requests)
        it.stop()
        music.state = music.state.at(2)
        val again = session()
        again.start(Handover(), "")
        runCurrent()
        assertTrue("claim" in server.requests)
        assertEquals(2, server.session.index)
    }

    @Test
    fun `accepts a claim that another device won`() = test {
        server.claimWins = false
        server.change { copy(active = Target("client", "pc")) }
        advanceTimeBy(10_100)
        assertTrue("claim" in server.requests)
        assertEquals(listOf("pause"), music.calls)
    }

    @Test
    fun `answers pings and fetches what it missed`() = test {
        val sync = """{"stream_id": "s", "player": ${AppJson.encodeToString(Session.serializer(), server.session)}}"""
        server.events.trySend(StreamEvent("sync", sync))
        server.change { copy(isPlaying = false) }
        server.events.trySend(StreamEvent("ping", "{}"))
        runCurrent()
        assertTrue("alive s" in server.requests)
        assertEquals(listOf("pause"), music.calls)
    }

    @Test
    fun `accepts a transfer and the volume of another device`() = test {
        server.change { copy(active = Target("client", "pc")) }
        server.publish()
        runCurrent()
        server.events.trySend(StreamEvent("transfer_request", """{"transfer_id": "t"}"""))
        runCurrent()
        assertTrue("accept t" in server.requests)
        assertTrue(music.state.playing)
        server.events.trySend(StreamEvent("player_volume", """{"volume": 0.25, "seq": 9}"""))
        runCurrent()
        assertEquals(0.25f, music.volume)
    }

    @Test
    fun `lets go after ten minutes of pause`() = test {
        music.tell(Cause.USER, music.state.copy(playing = false))
        advanceTimeBy(590_000)
        assertFalse(released)
        advanceTimeBy(20_000)
        assertTrue(released)
    }

    @Test
    fun `survives events of a newer server`() = test {
        server.events.trySend(StreamEvent("player", """{"new": true}"""))
        advanceTimeBy(2000)
        server.change { copy(isPlaying = false) }
        server.publish()
        advanceTimeBy(2000)
        assertEquals(listOf("pause"), music.calls)
    }
}
