package app.homejam.offline

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/**
 * Changes made without a connection: how they wait and what the pages show meanwhile (port of
 * `frontend/src/offline/changes.ts`). On the JSON of the API, so that every answer can be corrected no matter where it
 * came from. Both run the cases of `shared/change-cases.json`.
 *
 * A change is an object with `uid`, `at`, `type` and what belongs to the type. A playlist made here has a negative id until
 * the server gives it one.
 */
object Changes {
    fun like(track: JsonObject, liked: Boolean) = buildJsonObject {
        put("type", "like")
        put("track", track)
        put("liked", liked)
    }

    fun add(playlist: Long, track: JsonObject) = about("add", playlist) { put("track", track) }

    fun remove(playlist: Long, track: Long) = about("remove", playlist) { put("track_id", track) }

    fun order(playlist: Long, tracks: List<Long>) = about("order", playlist) { put("track_ids", JsonArray(tracks.map(::JsonPrimitive))) }

    fun create(playlist: JsonObject) = about("create", playlist.long("id")!!) { put("playlist", playlist) }

    fun edit(playlist: Long, fields: JsonObject) = about("edit", playlist) { put("fields", fields) }

    fun delete(playlist: Long) = about("delete", playlist) {}

    private fun about(type: String, playlist: Long, more: JsonObjectBuilder.() -> Unit) = buildJsonObject {
        put("type", type)
        put("playlist_id", playlist)
        more()
    }

    val JsonObject.type: String? get() = text("type")

    /** Null for a like. */
    val JsonObject.playlistId: Long? get() = long("playlist_id")

    val JsonObject.track: JsonObject get() = getValue("track").jsonObject

    /** The song that a change adds or removes. */
    private val JsonObject.trackId: Long?
        get() = when (type) {
            "add", "like" -> track.long("id")
            "remove" -> long("track_id")
            else -> null
        }

    fun JsonObject.long(name: String): Long? = (get(name) as? JsonPrimitive)?.longOrNull
    fun JsonObject.text(name: String): String? = (get(name) as? JsonPrimitive)?.contentOrNull
    fun JsonObject.flag(name: String): Boolean = (get(name) as? JsonPrimitive)?.booleanOrNull == true

    /** [change] behind what waits already. What it makes pointless goes. */
    fun withChange(waiting: List<JsonObject>, change: JsonObject): List<JsonObject> {
        val playlist = change.playlistId
        fun isSameSong(other: JsonObject) =
            (other.type == "add" || other.type == "remove") && other.playlistId == playlist && other.trackId == change.trackId
        return when (change.type) {
            "like" -> waiting.filterNot { it.type == "like" && it.trackId == change.trackId } + change
            "add" -> if (waiting.lastOrNull(::isSameSong)?.type == "add") waiting else waiting + change
            "remove" -> waiting.filterNot(::isSameSong) + change
            "order" -> waiting.filterNot { it.type == "order" && it.playlistId == playlist } + change
            "delete" -> {
                val rest = waiting.filterNot { it.playlistId == playlist }
                if (waiting.any { it.type == "create" && it.playlistId == playlist }) rest else rest + change
            }
            else -> waiting + change
        }
    }

    /** [current] in the order of [wanted]; what others added since stays at the end. */
    fun mergedOrder(wanted: List<Long>, current: List<Long>): List<Long> {
        val known = wanted.toSet()
        val there = current.toSet()
        return wanted.filter { it in there } + current.filter { it !in known }
    }

    private val PATH = Regex("/api/(\\w+)(?:/(-?\\d+))?(?:/(\\w+))?")

    /** What a page shows for [path] when the server answered [answer] and [changes] still wait. Null: it does not exist. */
    fun withChanges(path: String, answer: JsonElement?, changes: List<JsonObject>): JsonElement? {
        if (changes.isEmpty()) return answer
        val (resource, idText, part) = PATH.matchEntire(path.substringBefore('?'))?.destructured ?: return answer
        val id = idText.toLongOrNull()
        var result = answer
        if (resource == "playlists" && id != null && part.isEmpty()) {
            result = playlistDetail(answer as? JsonObject, id, changes)
        } else if (answer == null) {
            return null
        } else if (resource == "likes" && id == null) {
            result = likedSongs(answer.jsonArray, changes)
        } else if (resource == "playlists" && id == null) {
            result = playlistList(answer.jsonArray, changes, complete = "scope=discover" !in path)
        } else if (resource == "tracks" && id != null && part == "playlists") {
            result = playlistsOf(id, answer.jsonArray, changes)
        } else if (resource == "home" || resource == "search") {
            result = pageWithPlaylists(answer.jsonObject, changes, complete = resource == "home")
        }
        val likes = changes.filter { it.type == "like" }.associate { it.trackId to it.flag("liked") }
        return if (likes.isEmpty() || result == null) result else withLikes(result, likes)
    }

    private fun withLikes(value: JsonElement, likes: Map<Long?, Boolean>): JsonElement = when (value) {
        is JsonArray -> JsonArray(value.map { withLikes(it, likes) })
        is JsonObject ->
            if ("youtube_id" in value && "liked" in value) {
                likes[value.long("id")]?.let { value.with("liked", JsonPrimitive(it)) } ?: value
            } else {
                JsonObject(value.mapValues { withLikes(it.value, likes) })
            }
        else -> value
    }

    private fun JsonObject.with(name: String, value: JsonElement) = JsonObject(this + (name to value))

    private fun likedSongs(songs: JsonArray, changes: List<JsonObject>): JsonArray {
        var result = songs.map { it.jsonObject }
        for (change in changes) {
            if (change.type != "like") continue
            val known = result.any { it.long("id") == change.trackId }
            if (!change.flag("liked")) result = result.filterNot { it.long("id") == change.trackId }
            else if (!known) result = listOf(change.track) + result
        }
        return JsonArray(result)
    }

    private fun playlistDetail(answer: JsonObject?, id: Long, changes: List<JsonObject>): JsonObject? {
        var detail = answer
        for (change in changes) {
            if (change.playlistId != id) continue
            if (change.type == "delete") return null
            if (change.type == "create") detail = change.getValue("playlist").jsonObject.with("entries", JsonArray(emptyList()))
            val known = detail ?: continue
            when (change.type) {
                "edit" -> detail = JsonObject(known + change.getValue("fields").jsonObject)
                "add", "remove", "order" -> detail = withEntries(known, change)
            }
        }
        return detail
    }

    private fun entryTrack(entry: JsonObject): Long? = entry.track.long("id")

    private fun withEntries(detail: JsonObject, change: JsonObject): JsonObject {
        var entries = detail["entries"]?.jsonArray.orEmpty().map { it.jsonObject }
        when (change.type) {
            "add" -> {
                if (entries.any { entryTrack(it) == change.trackId }) return detail
                entries = entries + buildJsonObject {
                    put("track", change.track)
                    put("position", entries.size)
                    put("added_by", JsonNull)
                    put("added_at", change["at"] ?: JsonPrimitive(""))
                    put("can_remove", true)
                }
            }
            "remove" -> entries = entries.filterNot { entryTrack(it) == change.trackId }
            else -> {
                val byId = entries.associateBy(::entryTrack)
                entries = mergedOrder(orderOf(change), byId.keys.filterNotNull()).mapNotNull(byId::get)
            }
        }
        return JsonObject(
            detail + mapOf(
                "entries" to JsonArray(entries.mapIndexed { position, entry -> entry.with("position", JsonPrimitive(position)) }),
                "track_count" to JsonPrimitive(entries.size),
                "duration_s" to JsonPrimitive(entries.sumOf { it.track.long("duration_s") ?: 0 }),
            ),
        )
    }

    fun orderOf(change: JsonObject): List<Long> = change.getValue("track_ids").jsonArray.mapNotNull { (it as JsonPrimitive).longOrNull }

    /** [complete]: the list has every playlist of the user, so new ones belong into it. */
    private fun playlistList(answer: JsonArray, changes: List<JsonObject>, complete: Boolean): JsonArray {
        var list = answer.map { it.jsonObject }
        fun change(id: Long?, edit: (JsonObject) -> JsonObject) {
            list = list.map { if (it.long("id") == id) edit(it) else it }
        }
        for (change in changes) {
            val id = change.playlistId
            when (change.type) {
                "create" -> if (complete) list = listOf(change.getValue("playlist").jsonObject) + list
                "delete" -> list = list.filterNot { it.long("id") == id }
                "edit" -> change(id) { JsonObject(it + change.getValue("fields").jsonObject) }
                // Whether the song was in it is not known here; the number may be wrong until there is a connection.
                "remove" -> change(id) { it.with("track_count", JsonPrimitive(maxOf(0, (it.long("track_count") ?: 0) - 1))) }
                "add" -> change(id) {
                    val seconds = (it.long("duration_s") ?: 0) + (change.track.long("duration_s") ?: 0)
                    it.with("track_count", JsonPrimitive((it.long("track_count") ?: 0) + 1)).with("duration_s", JsonPrimitive(seconds))
                }
            }
        }
        return JsonArray(list)
    }

    private fun playlistsOf(track: Long, answer: JsonArray, changes: List<JsonObject>): JsonArray {
        var list = answer.map { it.jsonObject }
        for (change in changes) {
            val id = change.playlistId ?: continue
            val others = list.filterNot { it.playlistId == id }
            if (change.type == "delete" || (change.type == "remove" && change.trackId == track)) {
                list = others
            } else if (change.type == "add" && change.trackId == track && others.size == list.size) {
                list = list + buildJsonObject {
                    put("playlist_id", id)
                    put("can_remove", true)
                }
            }
        }
        return JsonArray(list)
    }

    private fun pageWithPlaylists(page: JsonObject, changes: List<JsonObject>, complete: Boolean): JsonObject {
        val deleted = changes.filter { it.type == "delete" }.map { it.playlistId }.toSet()
        return JsonObject(
            page.mapValues { (name, value) ->
                when {
                    value !is JsonArray -> value
                    name == "playlists" -> playlistList(value, changes, complete)
                    name == "recent" -> JsonArray(
                        value.filterNot { item ->
                            val list = (item as? JsonObject)?.get("playlist") as? JsonObject
                            list != null && list.long("id") in deleted
                        },
                    )
                    else -> value
                }
            },
        )
    }
}
