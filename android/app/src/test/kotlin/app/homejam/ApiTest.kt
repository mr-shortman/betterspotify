package app.homejam

import app.homejam.net.Api
import app.homejam.net.ApiException
import app.homejam.net.ApiJson
import app.homejam.net.MediaPath
import app.homejam.net.StreamEvent
import app.homejam.net.Track
import app.homejam.player.toEntry
import app.homejam.net.await
import app.homejam.net.originOf
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.Request
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class ApiTest {
    private val server = MockWebServer()
    private val other = MockWebServer()
    private lateinit var api: Api

    @Test
    fun losslessSourceUsesASeparateStream() {
        val song = ApiJson.decodeFromString<Track>(
            """{"id":7,"youtube_id":"version","title":"Test","artist":{"id":1,"name":"A"},
                "source_audio":{"codec":"flac","size_bytes":999,"sample_rate":44100,"flac":true,"lossless":true}}""",
        )
        assertEquals(44100, song.sourceAudio?.sampleRate)
        assertEquals("/api/tracks/7/stream.flac?v=version", MediaPath.stream(7, song.youtubeId, song.toEntry().flac))
        assertEquals("/api/tracks/7/stream?v=version", MediaPath.stream(7, song.youtubeId))
        assertFalse(song.copy(sourceAudio = null).toEntry().flac)
    }

    @Before
    fun start() {
        server.start()
        other.start()
        api = Api({ originOf(server.url("/").toString()) }, { "ba_secret" }, "client")
    }

    @After
    fun stop() {
        server.close()
        other.close()
    }

    @Test
    fun `sends login and client id`() = runBlocking {
        server.enqueue(MockResponse(body = "{}"))
        api.send("POST", "/api/player/command")
        val request = server.takeRequest()
        assertEquals("Bearer ba_secret", request.headers["Authorization"])
        assertEquals("client", request.headers["X-Client-Id"])
    }

    @Test
    fun `keeps the login away from other servers`() = runBlocking {
        other.enqueue(MockResponse(body = ""))
        api.client.newCall(Request.Builder().url(other.url("/x")).build()).await { }
        assertNull(other.takeRequest().headers["Authorization"])
        server.enqueue(MockResponse(code = 302, headers = okhttp3.Headers.headersOf("Location", other.url("/").toString())))
        assertEquals(302, runCatching { api.send("GET", "/api/player") }.exceptionOrNull().let { (it as ApiException).status })
        assertEquals(1, other.requestCount)
    }

    @Test
    fun `reads error codes`() = runBlocking {
        server.enqueue(MockResponse(code = 409, body = """{"error": {"code": "not_active", "message": "x"}}"""))
        val error = runCatching { api.send("GET", "/api/player") }.exceptionOrNull() as ApiException
        assertEquals(409, error.status)
        assertEquals("not_active", error.code)
    }

    @Test
    fun `knows whether the server answers`() = runBlocking {
        server.enqueue(MockResponse(body = "ok"))
        assertTrue(api.isReachable())
        server.close()
        assertFalse(api.isReachable())
        assertFalse(Api({ null }, { null }, "client").isReachable())
    }

    @Test
    fun `asks nobody in the offline mode`() = runBlocking {
        var offline = true
        val origin = originOf(server.url("/").toString())
        val quiet = Api({ origin }, { null }, "client") { offline }
        assertFalse(quiet.isReachable())
        assertTrue(runCatching { quiet.send("GET", "/api/player") }.exceptionOrNull() is java.io.IOException)
        assertTrue(runCatching { quiet.events("/api/events").toList() }.isFailure)
        assertEquals(0, server.requestCount)
        offline = false
        server.enqueue(MockResponse(body = "ok"))
        assertTrue(quiet.isReachable())
    }

    @Test
    fun `finds the server behind an address`() = runBlocking {
        val origin = originOf(server.url("/").toString())
        server.enqueue(MockResponse(body = """{"status": "ok"}"""))
        assertEquals(origin, api.findServer("$origin/login"))
        other.enqueue(MockResponse(code = 302, headers = okhttp3.Headers.headersOf("Location", server.url("/api/health").toString())))
        server.enqueue(MockResponse(body = """{"status": "ok"}"""))
        assertEquals("the one that really answers", origin, api.findServer(other.url("/").toString()))
        assertNull(other.takeRequest().headers["Authorization"])
        server.enqueue(MockResponse(body = "<html>"))
        assertEquals("no_server", runCatching { api.findServer(origin!!) }.exceptionOrNull().let { (it as ApiException).code })
        assertEquals("invalid_server", runCatching { api.findServer("two words") }.exceptionOrNull().let { (it as ApiException).code })
    }

    @Test
    fun `reads events`() = runBlocking {
        val body = "event: ping\ndata: {}\nid: 1\n\n: comment\n\nevent: player\ndata: {\"a\":\ndata: 1}\n\n"
        server.enqueue(MockResponse(body = body))
        assertEquals(
            listOf(StreamEvent("ping", "{}", "1"), StreamEvent("player", "{\"a\":\n1}", "1")),
            api.events("/api/events?client_id=client").toList(),
        )
    }

    @Test
    fun `normalizes addresses`() {
        assertEquals("https://music.example.net", originOf(" music.example.net/library?x=1 "))
        assertEquals("http://192.168.0.2:8000", originOf("http://192.168.0.2:8000/"))
        assertEquals("https://host", originOf("HTTPS://HOST:443"))
        assertEquals("https://host", originOf("https://user:pw@host"))
        assertNull(originOf(""))
        assertNull(originOf("ftp://host"))
        assertNull(originOf("https://"))
        assertNull(originOf("two words"))
    }
}
