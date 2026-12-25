package app.homejam

import app.homejam.net.ApiException
import app.homejam.net.PlayerContext
import app.homejam.player.Play
import app.homejam.player.PlayOutbox
import java.io.IOException
import java.time.Instant
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PlayOutboxTest {
    @get:Rule
    val folder = TemporaryFolder()

    private var user: Long? = 1
    private var failure: IOException? = null
    private var time = Instant.parse("2026-05-01T10:00:00Z")
    private val sent = mutableListOf<Pair<String, JsonObject>>()

    /** Like after a new start of the app. */
    private fun outbox() = PlayOutbox(folder.root.resolve("plays.json"), { user }, { path, body ->
        failure?.let { throw it }
        sent += path to body
    }, { time })

    private fun times() = sent.filter { it.first.endsWith("/batch") }.flatMap { (_, body) ->
        body["plays"]!!.jsonArray.map { it.jsonObject["played_at"]!!.jsonPrimitive.content }
    }

    @Test
    fun `plays without a connection wait with their time`() = runBlocking {
        failure = IOException("offline")
        outbox().send(Play(7, 30_000))
        time = time.plusSeconds(60)
        outbox().send(Play(8, 30_000), PlayerContext("playlist", 5))
        outbox().sendWaiting()
        assertEquals(0, sent.size)
        failure = null
        time = time.plusSeconds(60)
        outbox().send(Play(9, 30_000))
        assertEquals(listOf("/api/history", "/api/history/batch"), sent.map { it.first })
        assertEquals(listOf("2026-05-01T10:00:00Z", "2026-05-01T10:01:00Z"), times())
        val contexts = sent.last().second["plays"]!!.jsonArray.map { it.jsonObject["context"].toString() }
        assertEquals(listOf("null", """{"type":"playlist","id":5}"""), contexts)
        outbox().sendWaiting()
        assertEquals(2, sent.size)
    }

    @Test
    fun `another server does not get them`() = runBlocking {
        failure = IOException("offline")
        outbox().send(Play(7, 30_000))
        failure = null
        outbox().clear()
        outbox().sendWaiting()
        assertEquals(0, sent.size)
    }

    @Test
    fun `only the user who heard them sends them`() = runBlocking {
        failure = IOException("offline")
        outbox().send(Play(7, 30_000))
        failure = null
        user = 2
        outbox().sendWaiting()
        user = null
        outbox().sendWaiting()
        assertEquals(0, sent.size)
        user = 1
        outbox().sendWaiting()
        assertEquals(1, times().size)
    }

    @Test
    fun `what the server refuses does not block the others`() = runBlocking {
        failure = ApiException(404, "track_not_found")
        outbox().send(Play(7, 30_000))
        failure = ApiException(503, "http_error")
        outbox().send(Play(8, 30_000))
        failure = ApiException(422, "validation_error")
        outbox().sendWaiting()
        failure = null
        outbox().sendWaiting()
        assertEquals(0, sent.size)
    }

    @Test
    fun `an old page does not say who listens`() = runBlocking {
        user = null
        outbox().send(Play(7, 30_000))
        assertEquals(1, sent.size)
        failure = IOException("offline")
        outbox().send(Play(8, 30_000))
        failure = null
        user = -1
        outbox().sendWaiting()
        assertEquals(1, sent.size)
    }
}
