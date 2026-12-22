package app.betterspotify.session

import app.betterspotify.net.Api
import app.betterspotify.net.AppJson
import app.betterspotify.net.StreamEvent
import app.betterspotify.player.Entry
import app.betterspotify.player.Repeat
import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

@Serializable
data class Target(val kind: String, val id: String)

@Serializable
data class Context(val type: String? = null, val id: Long? = null)

/** `PlayerSession` of the server's player API. */
@Serializable
data class Session(
    val epoch: String,
    val seq: Long,
    val revision: Long,
    @SerialName("queue_revision") val queueRevision: Long,
    val index: Int,
    @SerialName("track_id") val trackId: Long? = null,
    val context: Context = Context(),
    val shuffle: Boolean = false,
    val repeat: Repeat = Repeat.OFF,
    @SerialName("is_playing") val isPlaying: Boolean,
    @SerialName("position_ms") val positionMs: Long,
    @SerialName("position_revision") val positionRevision: Long,
    val active: Target? = null,
)

@Serializable
data class Queue(
    @SerialName("queue_revision") val queueRevision: Long,
    val queue: List<Long>,
    @SerialName("original_queue") val originalQueue: List<Long>? = null,
    /** Positions of what the user queued. */
    val queued: List<Int> = emptyList(),
)

@Serializable
data class Alive(val epoch: String, val seq: Long, @SerialName("party_seq") val partySeq: Long = 0)

@Serializable
data class SyncData(@SerialName("stream_id") val streamId: String, val player: Session, val party: PartyView? = null)

@Serializable
data class VolumeData(val volume: Float? = null, val seq: Long = 0)

@Serializable
data class TransferData(@SerialName("transfer_id") val transferId: String)

@Serializable
internal data class Named(val name: String = "", val title: String = "")

@Serializable
internal data class TrackData(
    val id: Long,
    @SerialName("youtube_id") val youtubeId: String,
    val title: String,
    val artist: Named,
    val album: Named? = null,
    @SerialName("duration_s") val durationS: Long? = null,
    @SerialName("gain_db") val gainDb: Double? = null,
    @SerialName("has_cover") val hasCover: Boolean = false,
    val status: String,
) {
    fun entry() = Entry(
        id = id,
        youtubeId = youtubeId,
        title = title,
        artist = artist.name,
        album = album?.title,
        durationMs = (durationS ?: 0) * 1000,
        gainDb = gainDb,
        hasCover = hasCover,
        ready = status == "ready",
    )
}

@Serializable
private data class TrackPage(val items: List<TrackData>)

/** The requests of `/api/player`, all in the name of this app's client id. */
interface SessionApi {
    val clientId: String

    suspend fun session(): Session
    suspend fun queue(): Queue
    suspend fun tracks(ids: List<Long>): List<Entry>
    suspend fun patch(baseRevision: Long, automatic: Boolean, changes: JsonObject): Session
    suspend fun progress(positionRevision: Long, positionMs: Long, durationMs: Long, playing: Boolean, volume: Float): Session
    suspend fun claim(body: JsonObject): Session
    suspend fun transferHere(): Session
    suspend fun accept(transferId: String): Session
    suspend fun alive(streamId: String): Alive

    /** [registration] is the query string that makes this app a playback device. */
    fun events(registration: String): Flow<StreamEvent>
}

class HttpSessionApi(private val api: Api, override val clientId: String) : SessionApi, PartyApi {
    private suspend inline fun <reified T> call(method: String, path: String, body: JsonObject? = null): T =
        AppJson.decodeFromString(api.send(method, path, body))

    private fun mine(build: JsonObjectBuilder.() -> Unit = {}): JsonObject = buildJsonObject {
        put("client_id", clientId)
        build()
    }

    override suspend fun session(): Session = call("GET", "/api/player")

    override suspend fun queue(): Queue = call("GET", "/api/player/queue")

    override suspend fun tracks(ids: List<Long>): List<Entry> {
        val page: TrackPage = call("GET", "/api/tracks?ids=${ids.joinToString(",")}")
        return page.items.map(TrackData::entry)
    }

    override suspend fun patch(baseRevision: Long, automatic: Boolean, changes: JsonObject): Session =
        call("PATCH", "/api/player", mine {
            put("base_revision", baseRevision)
            put("automatic", automatic)
            put("changes", changes)
        })

    override suspend fun progress(
        positionRevision: Long,
        positionMs: Long,
        durationMs: Long,
        playing: Boolean,
        volume: Float,
    ): Session = call("POST", "/api/player/progress", mine {
        put("position_revision", positionRevision)
        put("position_ms", positionMs)
        if (durationMs > 0) put("duration_ms", durationMs) else put("duration_ms", JsonNull)
        put("is_playing", playing)
        put("volume", volume)
    })

    override suspend fun claim(body: JsonObject): Session =
        call("POST", "/api/player/claim", JsonObject(mine() + body))

    override suspend fun transferHere(): Session = call("POST", "/api/player/transfer", mine {
        put("kind", "client")
        put("id", clientId)
    })

    override suspend fun accept(transferId: String): Session = call("POST", "/api/player/transfer/$transferId/accept")

    override suspend fun alive(streamId: String): Alive =
        call("POST", "/api/events/alive", buildJsonObject { put("stream_id", streamId) })

    override fun events(registration: String): Flow<StreamEvent> = api.events("/api/events$registration")

    override suspend fun party(): PartyView = call("GET", "/api/party")

    override suspend fun partyQueue(): PartyQueue = call("GET", "/api/party/queue")

    override suspend fun partyCommand(command: JsonObject): PartyView =
        call("POST", "/api/party/command", buildJsonObject { put("command", command) })

    override suspend fun leaveSpeakers(): PartyView = call("PUT", "/api/party/speakers", buildJsonObject {
        put("kind", "client")
        put("id", clientId)
        put("on", false)
    })
}
