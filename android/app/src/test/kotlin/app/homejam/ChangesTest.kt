package app.homejam

import app.homejam.net.ApiException
import app.homejam.net.ArtistRef
import app.homejam.net.ApiJson
import app.homejam.net.Playlist
import app.homejam.net.PlaylistDetail
import app.homejam.net.Track
import app.homejam.net.Transport
import app.homejam.net.UserRef
import app.homejam.offline.ChangeOutbox
import app.homejam.offline.Changes
import java.io.File
import java.io.IOException
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** The web app and the iOS app run the same cases, see `changes.test.ts` and `ChangesTests.swift`. */
class ChangesTest {
    private val cases = ApiJson.parseToJsonElement(shared("change-cases.json")).jsonObject

    private fun rows(name: String) = cases.getValue(name).jsonArray.map { it.jsonObject }

    private fun JsonObject.changes(name: String) = getValue(name).jsonArray.map { it.jsonObject }

    private fun JsonObject.ids(name: String) = getValue(name).jsonArray.map { it.jsonPrimitive.long }

    @Test
    fun `what waits`() {
        for (row in rows("waiting")) {
            val result = Changes.withChange(row.changes("waiting"), row.getValue("change").jsonObject)
            assertEquals(row["why"].toString(), row.changes("result"), result)
        }
    }

    @Test
    fun `what the pages show`() {
        for (row in rows("answers")) {
            val answer = row["answer"].takeIf { it != JsonNull }
            val result = Changes.withChanges(row.getValue("path").jsonPrimitive.content, answer, row.changes("changes"))
            assertEquals(row["why"].toString(), row["expected"], result ?: JsonNull)
        }
    }

    @Test
    fun `the order of a playlist that others changed`() {
        for (row in rows("orders")) assertEquals(row.ids("result"), Changes.mergedOrder(row.ids("wanted"), row.ids("current")))
    }
}

class ChangeOutboxTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val sent = mutableListOf<Pair<String, JsonObject?>>()
    private val answers = mutableMapOf<String, () -> String>()
    private var online = true
    private val refusals = mutableListOf<Int>()

    private val server = object : Transport {
        override suspend fun send(method: String, path: String, body: JsonObject?): String {
            if (method != "GET") sent += "$method $path" to body
            return answers["$method $path"]?.invoke() ?: ""
        }
    }

    private fun track(id: Long) = Track(id = id, title = "Song $id", artist = ArtistRef(1, "A"), youtubeId = "yt$id", status = "ready")

    /** Like after a new start of the app. */
    private fun outbox() = ChangeOutbox(
        File(folder.root, "changes.json"), UserRef(1, "ann"), server, { online }, {}, { refusals += it },
    )

    private fun requests() = sent.map { it.first }

    private fun detail(id: Long, vararg tracks: Long): String {
        val entries = tracks.joinToString { """{"track":${ApiJson.encodeToString(Track.serializer(), track(it))}}""" }
        return """{"id":$id,"name":"Road","owner":{"id":1,"username":"ann"},"entries":[$entries]}"""
    }

    @Test
    fun `with a connection they arrive at once`() = runBlocking {
        outbox().like(track(9), true)
        assertEquals(listOf("PUT /api/likes/9"), requests())
        assertFalse(File(folder.root, "changes.json").exists())
    }

    @Test
    fun `without one they wait, also through a new start`() = runBlocking {
        online = false
        val first = outbox()
        first.like(track(9), true)
        first.add(5, track(9))
        first.order(5, listOf(9, 2, 1))
        assertEquals(emptyList<String>(), requests())
        val second = outbox()
        val shown = ApiJson.decodeFromString<PlaylistDetail>(second.complete("/api/playlists/5", detail(5, 1, 2))!!)
        assertEquals(listOf(9L, 2L, 1L), shown.tracks.map(Track::id))
        assertTrue(shown.tracks.first().liked)

        online = true
        answers["GET /api/playlists/5"] = { detail(5, 1, 2, 9, 4) }
        second.sendWaiting()
        assertEquals(listOf("PUT /api/likes/9", "POST /api/playlists/5/tracks", "PATCH /api/playlists/5/tracks/order"), requests())
        assertEquals("[9,2,1,4]", (sent.last().second!!["track_ids"] as JsonArray).toString())
        assertEquals(listOf(0), refusals)
        assertFalse(File(folder.root, "changes.json").exists())
    }

    @Test
    fun `a new playlist gets its id later`() = runBlocking {
        online = false
        val outbox = outbox()
        val made = outbox.create("Mix", "", "private")
        outbox.add(made.id, track(1))
        assertTrue(made.id < 0 && outbox.isLocal("/api/playlists/${made.id}"))
        val lists = ApiJson.decodeFromString<List<Playlist>>(outbox.complete("/api/playlists?scope=library", "[]")!!)
        assertEquals(listOf("Mix" to 1), lists.map { it.name to it.trackCount })

        online = true
        answers["POST /api/playlists"] = { """{"id":77,"name":"Mix","owner":{"id":1,"username":"ann"}}""" }
        outbox.sendWaiting()
        assertEquals(listOf("POST /api/playlists", "POST /api/playlists/77/tracks"), requests())
        assertTrue("key" in sent.first().second!!)
        assertEquals("/api/playlists/77/tracks", outbox().realPath("/api/playlists/${made.id}/tracks"))
    }

    @Test
    fun `what does not arrive waits, what is refused does not`() = runBlocking {
        val outbox = outbox()
        answers["PUT /api/likes/9"] = { throw IOException("no connection") }
        outbox.like(track(9), true)
        outbox.add(5, track(9))
        outbox.delete(6)
        outbox.sendWaiting()
        assertEquals(3, outbox.waiting.size)
        assertEquals(emptyList<Int>(), refusals)

        answers.remove("PUT /api/likes/9")
        answers["POST /api/playlists/5/tracks"] = { throw ApiException(403, "forbidden") }
        answers["DELETE /api/playlists/6"] = { throw ApiException(404, "playlist_not_found") }
        outbox.sendWaiting()
        assertEquals(0, outbox.waiting.size)
        assertEquals(listOf(1), refusals)
        val error = assertThrows(ApiException::class.java) { runBlocking { outbox.add(5, track(9)) } }
        assertEquals("forbidden", error.code)
    }
}
