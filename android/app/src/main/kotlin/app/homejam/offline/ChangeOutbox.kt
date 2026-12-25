package app.homejam.offline

import app.homejam.net.ApiException
import app.homejam.net.ApiJson
import app.homejam.net.AppJson
import app.homejam.net.Playlist
import app.homejam.net.PlaylistDetail
import app.homejam.net.Track
import app.homejam.net.Transport
import app.homejam.net.UserRef
import app.homejam.net.get
import app.homejam.offline.Changes.flag
import app.homejam.offline.Changes.long
import app.homejam.offline.Changes.playlistId
import app.homejam.offline.Changes.text
import app.homejam.offline.Changes.track
import app.homejam.offline.Changes.type
import java.io.File
import java.io.IOException
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put

/** The server refused it, or did not answer; a proxy in front of it answers with a page of its own. */
private val Throwable.isUnreachable: Boolean
    get() = this is IOException && (this !is ApiException || (status in 502..504 && code == "http_error"))

private val Throwable.mayWorkLater: Boolean
    get() = this is IOException && (this !is ApiException || status >= 500 || status == 401 || status == 429)

/**
 * Likes and changes of playlists: they go to the server at once or, without a connection, as soon as there is one
 * (port of `offline/sendChanges.ts` and `offline/waitingChanges.ts` in the web app). The server can take each of them twice,
 * because an answer may get lost. What waits is in [file]. Main thread only.
 */
class ChangeOutbox(
    private val file: File,
    private val me: UserRef,
    private val transport: Transport,
    private val isOnline: () -> Boolean,
    /** Something waits now; [sendWaiting] sends it. */
    private val onWaiting: () -> Unit,
    /** Something arrived; so many changes were not possible any more. */
    private val onSent: (refused: Int) -> Unit,
    private val now: () -> Instant = Instant::now,
) {
    /** [ids]: the id on the server by the negative one of this device, for pages that still have that one. */
    @Serializable
    private data class Stored(val waiting: List<JsonObject> = emptyList(), val ids: Map<Long, Long> = emptyMap())

    /** One after the other, so that the last state wins. */
    private val disk = Dispatchers.IO.limitedParallelism(1)
    private var stored = read()
    private val sending = Mutex()
    private var underway: String? = null
    private var lastId = now().toEpochMilli() * 1000

    val waiting: List<JsonObject> get() = stored.waiting

    private fun read(): Stored = try {
        if (file.exists()) AppJson.decodeFromString(Stored.serializer(), file.readText()) else Stored()
    } catch (_: IllegalArgumentException) {
        Stored()
    } catch (_: IOException) {
        Stored()
    }

    private suspend fun store(new: Stored) {
        stored = new
        withContext(disk) {
            try {
                if (new == Stored()) {
                    file.delete()
                    return@withContext
                }
                file.parentFile?.mkdirs()
                val part = File(file.path + ".part")
                part.writeText(AppJson.encodeToString(Stored.serializer(), new))
                part.renameTo(file)
            } catch (_: IOException) {
                // The device is full: only until the app closes.
            }
        }
    }

    // --- what the pages show -------------------------------------------------------------------------------

    /** The id the server knows, or the one of this device while it has none. */
    fun real(playlist: Long): Long = stored.ids[playlist] ?: playlist

    fun realPath(path: String): String = LOCAL.replace(path) { "/api/playlists/${real(it.groupValues[1].toLong())}" }

    /** The server cannot answer: it does not know the playlist yet. */
    fun isLocal(path: String): Boolean = LOCAL.containsMatchIn(path)

    /** [answer] with the changes the server does not know yet; null when it does not exist. */
    fun complete(path: String, answer: String?): String? {
        if (waiting.isEmpty()) return answer
        return Changes.withChanges(path, answer?.let(ApiJson::parseToJsonElement), waiting)?.toString()
    }

    // --- changes -------------------------------------------------------------------------------------------

    suspend fun like(track: Track, liked: Boolean) {
        submit(Changes.like(ApiJson.encodeToJsonElement(track.copy(liked = liked)).jsonObject, liked))
    }

    suspend fun add(playlist: Long, track: Track) {
        submit(Changes.add(real(playlist), ApiJson.encodeToJsonElement(track).jsonObject))
    }

    suspend fun remove(playlist: Long, track: Long) {
        submit(Changes.remove(real(playlist), track))
    }

    suspend fun order(playlist: Long, tracks: List<Long>) {
        submit(Changes.order(real(playlist), tracks))
    }

    suspend fun edit(playlist: Long, name: String, description: String, visibility: String) {
        submit(Changes.edit(real(playlist), fields(name, description, visibility)))
    }

    suspend fun delete(playlist: Long) {
        submit(Changes.delete(real(playlist)))
    }

    /** Without a connection it is a playlist of this device until the server knows it. */
    suspend fun create(name: String, description: String, visibility: String): Playlist {
        lastId += 1
        val at = now().toString()
        val local = Playlist(
            -lastId, name, description, visibility, me, isOwner = true, canAdd = true, canReorder = true, updatedAt = at, createdAt = at,
        )
        return submit(Changes.create(ApiJson.encodeToJsonElement(local).jsonObject)) ?: local
    }

    private fun fields(name: String, description: String, visibility: String) = buildJsonObject {
        put("name", name)
        put("description", description)
        put("visibility", visibility)
    }

    /** Returns when the server knows the change or it waits; throws when the server refuses it. */
    private suspend fun submit(content: JsonObject): Playlist? {
        val change = JsonObject(
            content + mapOf("uid" to JsonPrimitive(UUID.randomUUID().toString()), "at" to JsonPrimitive(now().toString())),
        )
        // Behind what waits already: it may be about a playlist that the server does not know yet.
        if (isOnline() && waiting.isEmpty()) {
            try {
                return send(change)
            } catch (e: IOException) {
                if (!e.isUnreachable) throw e
            }
        }
        wait(change)
        onWaiting()
        return null
    }

    private suspend fun wait(change: JsonObject) {
        val first = waiting.firstOrNull()
        // The server may be making the playlist at this moment, so it has to hear that it is not wanted any more.
        val beingMade = first?.type == "create" && first.text("uid") == underway
        val next = if (beingMade && change.type == "delete" && change.playlistId == first.playlistId) {
            listOf(first) + Changes.withChange(waiting.drop(1), change)
        } else {
            Changes.withChange(waiting, change)
        }
        store(stored.copy(waiting = next))
    }

    /** Send what waits, one after the other in the order it was done. What does not arrive goes on waiting. */
    suspend fun sendWaiting() {
        if (!sending.tryLock()) return
        var arrived = 0
        var refused = 0
        try {
            while (isOnline()) {
                val change = waiting.firstOrNull() ?: break
                underway = change.text("uid")
                try {
                    val made = send(change)
                    if (made != null) made(change, made.id) else done(change)
                } catch (e: IOException) {
                    if (e.mayWorkLater) break
                    // It would never get through and block the others.
                    done(change)
                    if (!isGoneAnyway(change, e)) refused += 1
                }
                arrived += 1
            }
        } finally {
            underway = null
            sending.unlock()
        }
        if (arrived > 0) onSent(refused)
    }

    private suspend fun done(change: JsonObject) =
        store(stored.copy(waiting = waiting.filterNot { it.text("uid") == change.text("uid") }))

    /** Everything else that waits for the playlist means its new id. */
    private suspend fun made(change: JsonObject, id: Long) {
        val local = change.playlistId ?: return
        val rest = waiting.filterNot { it.text("uid") == change.text("uid") }
            .map { if (it.playlistId == local) JsonObject(it + ("playlist_id" to JsonPrimitive(id))) else it }
        store(Stored(rest, (stored.ids + (local to id)).entries.toList().takeLast(MAX_IDS).associate { it.key to it.value }))
    }

    /** Whoever takes something away wanted it gone. */
    private fun isGoneAnyway(change: JsonObject, error: IOException): Boolean {
        val takesAway = change.type == "delete" || change.type == "remove" || (change.type == "like" && !change.flag("liked"))
        return takesAway && (error as? ApiException)?.status == 404
    }

    /** The answer of the server, which only a new playlist needs. */
    private suspend fun send(change: JsonObject): Playlist? {
        val path = "/api/playlists/${change.playlistId}"
        when (change.type) {
            "like" -> transport.send(if (change.flag("liked")) "PUT" else "DELETE", "/api/likes/${change.track.long("id")}")
            "create" -> {
                val list = change.getValue("playlist").jsonObject
                val fields = fields(list.text("name").orEmpty(), list.text("description").orEmpty(), list.text("visibility").orEmpty())
                val body = JsonObject(fields + ("key" to change.getValue("uid")))
                return ApiJson.decodeFromString(Playlist.serializer(), transport.send("POST", "/api/playlists", body))
            }
            "edit" -> transport.send("PATCH", path, change.getValue("fields").jsonObject)
            "delete" -> transport.send("DELETE", path)
            "add" -> transport.send("POST", "$path/tracks", trackIds(listOf(change.track.long("id"))))
            "remove" -> transport.send("DELETE", "$path/tracks", trackIds(listOf(change.long("track_id"))))
            "order" -> {
                val current = transport.get<PlaylistDetail>(path).tracks.map(Track::id)
                val wanted = Changes.mergedOrder(Changes.orderOf(change), current)
                if (wanted != current) transport.send("PATCH", "$path/tracks/order", trackIds(wanted))
            }
        }
        return null
    }

    private fun trackIds(ids: List<Long?>) = buildJsonObject { put("track_ids", JsonArray(ids.map(::JsonPrimitive))) }

    private companion object {
        val LOCAL = Regex("^/api/playlists/(-\\d+)")
        const val MAX_IDS = 100
    }
}
