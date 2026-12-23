package app.betterspotify

import app.betterspotify.net.Api
import app.betterspotify.net.ApiException
import app.betterspotify.net.StreamEvent
import app.betterspotify.net.await
import app.betterspotify.net.originOf
import app.betterspotify.web.PageMessage
import app.betterspotify.web.readPageMessage
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.Request
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class ApiTest {
    private val server = MockWebServer()
    private val other = MockWebServer()
    private lateinit var api: Api

    @Before
    fun start() {
        server.start()
        other.start()
        api = Api({ originOf(server.url("/").toString()) }, { "bs_session=secret" }, "client")
    }

    @After
    fun stop() {
        server.close()
        other.close()
    }

    @Test
    fun `sends login, origin and client id`() = runBlocking {
        server.enqueue(MockResponse(body = "{}"))
        api.send("POST", "/api/player/command")
        val request = server.takeRequest()
        assertEquals("bs_session=secret", request.headers["Cookie"])
        assertEquals(originOf(server.url("/").toString()), request.headers["Origin"])
        assertEquals("client", request.headers["X-Client-Id"])
    }

    @Test
    fun `keeps the login away from other servers`() = runBlocking {
        other.enqueue(MockResponse(body = ""))
        api.client.newCall(Request.Builder().url(other.url("/x")).build()).await { }
        assertNull(other.takeRequest().headers["Cookie"])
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
    fun `reads events`() = runBlocking {
        val body = "event: ping\ndata: {}\nid: 1\n\n: comment\n\nevent: player\ndata: {\"a\":\ndata: 1}\n\n"
        server.enqueue(MockResponse(body = body))
        assertEquals(
            listOf(StreamEvent("ping", "{}"), StreamEvent("player", "{\"a\":\n1}")),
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

class ProtocolTest {
    @Test
    fun `understands every message of the page`() {
        val messages = Json.parseToJsonElement(shared("app-messages.json")).jsonObject["page"]!!.jsonArray
        for (message in messages) assertNotNull(message.toString(), readPageMessage(message.toString()))
        assertEquals(
            "every message has an example",
            PageMessage.serializer().descriptor.getElementDescriptor(1).elementsCount,
            messages.map { (it as JsonObject)["type"]!!.jsonPrimitive.content }.toSet().size,
        )
    }

    @Test
    fun `ignores unknown messages and fields`() {
        assertNull(readPageMessage("""{"type": "later"}"""))
        assertNull(readPageMessage("nonsense"))
        assertEquals(PageMessage.Hello(1), readPageMessage("""{"type": "hello", "protocol": 1, "more": true}"""))
    }
}
