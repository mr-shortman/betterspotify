package app.homejam.player

import app.homejam.net.ApiException
import app.homejam.net.ApiJson
import app.homejam.net.AppJson
import app.homejam.net.PlayerContext
import java.io.File
import java.io.IOException
import java.time.Instant
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/**
 * Plays on their way to the server, like `player/playOutbox.ts` in the web app. One that does not arrive waits in
 * [file] with the time it was heard at. The server counts a play with the same time only once, so sending again is safe.
 * [user] is null when nobody is logged in.
 */
class PlayOutbox(
    private val file: File,
    private val user: () -> Long?,
    private val post: suspend (path: String, body: JsonObject) -> Unit,
    private val now: () -> Instant = Instant::now,
    private val io: CoroutineDispatcher = Dispatchers.IO,
) {
    @Serializable
    private data class Waiting(
        val userId: Long,
        val trackId: Long,
        val playedMs: Long,
        val playedAt: String,
        val context: PlayerContext? = null,
    ) {
        fun write(to: JsonObjectBuilder) {
            to.put("track_id", trackId)
            to.put("played_ms", playedMs)
            to.put("played_at", playedAt)
            to.put("context", ApiJson.encodeToJsonElement(context))
        }
    }

    private val sending = Mutex()

    /** [source] is where the song came from, null when the user queued it. */
    suspend fun send(play: Play, source: PlayerContext? = null) {
        val waiting = Waiting(user() ?: NOBODY, play.trackId, play.playedMs, now().toString(), source)
        try {
            post("/api/history", buildJsonObject { waiting.write(this) })
        } catch (e: IOException) {
            if (waiting.userId != NOBODY && isTemporary(e)) withContext(io) { change { it + waiting } }
            return
        }
        // There is a connection.
        sendWaiting()
    }

    /** What does not arrive goes on waiting. */
    suspend fun sendWaiting() = sending.withLock {
        val userId = user() ?: return@withLock
        while (true) {
            val plays = withContext(io) { read() }.filter { it.userId == userId }.take(MAX_BATCH)
            if (plays.isEmpty()) return@withLock
            val body = buildJsonObject {
                putJsonArray("plays") { for (play in plays) addJsonObject { play.write(this) } }
            }
            try {
                post("/api/history/batch", body)
            } catch (e: IOException) {
                // Refused for good: it would never get through and block the others.
                if (isTemporary(e)) return@withLock
            }
            withContext(io) { change { it - plays.toSet() } }
        }
    }

    /** Another server: the same ids mean other users and songs there. */
    @Synchronized
    fun clear() {
        file.delete()
    }

    private fun isTemporary(error: IOException): Boolean =
        error !is ApiException || error.status >= 500 || error.status == 401 || error.status == 429

    @Synchronized
    private fun read(): List<Waiting> = try {
        if (file.exists()) AppJson.decodeFromString(LIST, file.readText()) else emptyList()
    } catch (_: IllegalArgumentException) {
        emptyList()
    } catch (_: IOException) {
        emptyList()
    }

    @Synchronized
    private fun change(edit: (List<Waiting>) -> List<Waiting>) {
        val part = File(file.path + ".part")
        try {
            part.writeText(AppJson.encodeToString(LIST, edit(read()).takeLast(MAX_WAITING)))
            part.renameTo(file)
        } catch (_: IOException) {
            // The device is full.
        }
    }

    companion object {
        /** As in `api/history.py`. */
        const val MAX_BATCH = 500

        /** Weeks of music without a connection; then the oldest ones go. */
        const val MAX_WAITING = 5000
        private const val NOBODY = -1L
        private val LIST = ListSerializer(Waiting.serializer())
    }
}
