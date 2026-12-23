package app.betterspotify

import app.betterspotify.net.AppJson
import app.betterspotify.net.StreamEvent
import app.betterspotify.player.Cause
import app.betterspotify.player.Interruption
import app.betterspotify.player.Repeat
import app.betterspotify.session.Alive
import app.betterspotify.session.BackgroundParty
import app.betterspotify.session.PartyApi
import app.betterspotify.session.PartyQueue
import app.betterspotify.session.PartyView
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
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val PHONE = "phone"

/** A party of three songs of 180 s with the entries 11, 12 and 13. */
private class FakeParty(private val now: () -> Long) : PartyApi {
    override val clientId = PHONE
    var seq = 1L
    var entry = 11
    var startAt = -10_000L
    var playing = true
    var speaker = true
    var over = false
    var overlapMs = 0
    var online = true
    val commands = mutableListOf<String>()
    val events = Channel<StreamEvent>(Channel.UNLIMITED)

    private fun json(): String {
        val position = if (playing) now() - startAt else 10_000
        val speakers = if (speaker) """{"kind":"client","id":"$PHONE","volume":0.5}""" else ""
        val party = """{"id":"p","queue_revision":4,"entry_id":$entry,"next_entry_id":${entry + 1},"is_playing":$playing,"position_ms":${position.coerceAtLeast(0)},
            "duration_ms":180000,"overlap_ms":$overlapMs.0,"repeat":"all","crossfade_s":${overlapMs / 1000},"start_at_ms":${if (playing) startAt else null},"now_ms":${now()},"speakers":[$speakers]}"""
        return """{"epoch":"e","seq":$seq,"party":${if (over) null else party},"invitations":[]}"""
    }

    fun publish(change: FakeParty.() -> Unit = {}) {
        change()
        seq += 1
        events.trySend(StreamEvent("party", json()))
    }

    private fun view(): PartyView {
        if (!online) throw IOException("offline")
        return AppJson.decodeFromString(json())
    }

    override suspend fun party() = view()

    override suspend fun partyQueue(): PartyQueue {
        val entries = (1..3).joinToString(",") {
            """{"id":${10 + it},"track":{"id":$it,"youtube_id":"vid$it","title":"Song $it","artist":{"id":1,"name":"Artist"},
                "duration_s":180,"status":"ready"},"added_by":null}"""
        }
        return AppJson.decodeFromString("""{"queue_revision":4,"entries":[$entries]}""")
    }

    override suspend fun partyCommand(command: JsonObject): PartyView {
        commands += command.toString()
        return view()
    }

    override suspend fun leaveSpeakers(): PartyView {
        commands += "leave"
        speaker = false
        seq += 1
        return view()
    }

    override suspend fun alive(streamId: String) = Alive("e", 0, seq)

    override fun events(registration: String): Flow<StreamEvent> = events.receiveAsFlow()
}

@OptIn(ExperimentalCoroutinesApi::class)
class BackgroundPartyTest {
    private val music = FakePlayer()
    private var released = false

    private fun test(body: suspend TestScope.(FakeParty) -> Unit) = runTest {
        val server = FakeParty { currentTime }
        val party = BackgroundParty(music, server, backgroundScope, { currentTime }, { released = true })
        party.start("?client_id=$PHONE")
        server.publish()
        runCurrent()
        body(server)
        party.stop()
    }

    @Test
    fun `takes over what the page has started without a jump`() = test {
        assertEquals(listOf("queue [1, 2, 3] 0 null"), music.calls)
        assertEquals(0.5f, music.volume)
    }

    @Test
    fun `plays earlier when it is heard too late`() = runTest {
        val server = FakeParty { currentTime }
        val party = BackgroundParty(music, server, backgroundScope, { currentTime }, { released = true })
        server.publish { startAt = 600 }
        party.start("?client_id=$PHONE", offsetMs = 200)
        runCurrent()
        assertFalse(music.state.playing)
        advanceTimeBy(401)
        assertTrue(music.state.playing)
        party.stop()
    }

    @Test
    fun `starts together with the others`() = test { server ->
        music.calls.clear()
        server.publish {
            entry = 12
            startAt = 600
        }
        runCurrent()
        assertEquals(listOf("jump 1 0", "pause"), music.calls)
        advanceTimeBy(599)
        assertFalse(music.state.playing)
        advanceTimeBy(2)
        assertTrue(music.state.playing)
    }

    @Test
    fun `catches up when it is too far away`() = test {
        music.calls.clear()
        advanceTimeBy(BackgroundParty.CHECK_MS + 1)
        // The fake player stands still at 10 s.
        assertEquals(listOf("seek 20000"), music.calls)
    }

    @Test
    fun `is not sent back when the next track begins before the server tells it`() = test { server ->
        server.publish { startAt = currentTime - 179_900 }
        runCurrent()
        music.calls.clear()
        music.tell(Cause.AUTO, music.state.copy(index = 1, trackId = 2, positionMs = 0), entered = true)
        advanceTimeBy(BackgroundParty.CHECK_MS + 1)
        assertEquals(emptyList<String>(), music.calls)
        assertEquals(emptyList<String>(), server.commands)
    }

    @Test
    fun `repeats and fades like the party, and may be a little ahead`() = test { server ->
        server.publish {
            overlapMs = 6000
            startAt = currentTime - 173_000
        }
        runCurrent()
        assertEquals(Repeat.ALL, music.repeat)
        assertEquals(6000L, music.crossfadeMs)
        music.calls.clear()
        music.tell(Cause.AUTO, music.state.copy(index = 1, trackId = 2, positionMs = 0), entered = true)
        server.publish()
        runCurrent()
        assertEquals(emptyList<String>(), music.calls)
    }

    @Test
    fun `buttons of the notification are commands`() = test { server ->
        music.tell(Cause.USER, music.state.copy(playing = false))
        runCurrent()
        server.publish { playing = false }
        runCurrent()
        music.tell(Cause.USER, music.state.copy(positionMs = 50_000), jumped = true)
        runCurrent()
        music.tell(Cause.USER, music.state.copy(index = 1, trackId = 2, positionMs = 0), entered = true)
        runCurrent()
        assertEquals(
            listOf(
                """{"type":"pause"}""",
                """{"type":"seek","entry_id":11,"position_ms":50000}""",
                """{"type":"next","entry_id":11}""",
            ),
            server.commands,
        )
    }

    @Test
    fun `a call does not end it, another music app does`() = test { server ->
        val state = music.state
        music.tell(Cause.USER, state.copy(playing = false), interruption = Interruption.SHORT)
        runCurrent()
        assertEquals(emptyList<String>(), server.commands)
        assertFalse(released)
        music.tell(Cause.USER, state.copy(playing = false), interruption = Interruption.LOST)
        runCurrent()
        assertEquals(listOf("leave"), server.commands)
        assertTrue(released)
    }

    @Test
    fun `lets go when the party is over`() = test { server ->
        server.publish { over = true }
        runCurrent()
        assertTrue(released)
    }

    @Test
    fun `finds out with a ping what it missed`() = test { server ->
        server.events.trySend(
            StreamEvent(
                "sync",
                """{"stream_id":"s","player":{"epoch":"e","seq":1,"revision":1,"queue_revision":1,"index":-1,"is_playing":false,
                    "position_ms":0,"position_revision":1}}""",
            ),
        )
        server.playing = false
        server.seq += 1
        server.events.trySend(StreamEvent("ping", "{}"))
        runCurrent()
        assertFalse(music.state.playing)
    }

    @Test
    fun `plays on without a connection`() = test { server ->
        server.online = false
        server.events.close(IOException("gone"))
        advanceTimeBy(60_000)
        assertTrue(music.state.playing)
        assertFalse(released)
    }
}
