package app.betterspotify.web

import app.betterspotify.net.AppJson
import app.betterspotify.offline.Download
import app.betterspotify.player.Entry
import app.betterspotify.player.PlayerState
import app.betterspotify.player.Repeat
import app.betterspotify.session.Handover
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Versions of the protocol this app speaks. The page picks the highest one it knows as well and names it in `hello`;
 * without a common one it plays like in a browser. A change that an older page or app would misunderstand needs a new
 * version; new fields and new messages do not, both sides ignore what they do not know. The other half is
 * `frontend/src/native/app.ts`.
 */
val PROTOCOLS = listOf(1)

/** What the page may ask for beyond the protocol: this app can be a speaker of a party, and use no network at all. */
val FEATURES = listOf("party", "offline_mode")

/** What the page sends. */
@Serializable
sealed interface PageMessage {
    @Serializable
    @SerialName("hello")
    data class Hello(val protocol: Int) : PageMessage

    /** The query string that registers this device with the event stream. */
    @Serializable
    @SerialName("registration")
    data class Registration(val query: String) : PageMessage

    /** How the player should be. `seq` comes back as `ack`, so that the page can tell old answers from new ones. */
    @Serializable
    @SerialName("player")
    data class Player(
        val seq: Int,
        val queue: List<Entry>? = null,
        val index: Int,
        val playing: Boolean,
        val positionMs: Long? = null,
        val repeat: Repeat,
        val volume: Float,
        val normalize: Boolean,
        /** 0 is off, also for a page that does not know it. */
        val crossfadeMs: Long = 0,
        val takeover: Boolean = false,
        /** The queue is the one of a party. */
        val party: Boolean = false,
    ) : PageMessage

    /** This device does not make the sound any more. */
    @Serializable
    @SerialName("release")
    data class Release(val seq: Int) : PageMessage

    /** The answer to `suspend`. */
    @Serializable
    @SerialName("handover")
    data class PageHandover(val session: Handover) : PageMessage

    /** The answer to `back` when the page has nothing to close or to go back to. */
    @Serializable
    @SerialName("leave")
    data object Leave : PageMessage

    @Serializable
    @SerialName("theme")
    data class Theme(val light: Boolean) : PageMessage

    /** The switch of the page, sent at every start as well. [userId] is who is logged in. */
    @Serializable
    @SerialName("offline_mode")
    data class OfflineMode(val on: Boolean, val userId: Long) : PageMessage

    @Serializable
    @SerialName("change_server")
    data object ChangeServer : PageMessage

    // Downloads. Each one is answered by `result` with the same `id`.

    sealed interface Request : PageMessage {
        val id: Int
    }

    @Serializable
    @SerialName("offline_read")
    data class OfflineRead(override val id: Int) : Request

    @Serializable
    @SerialName("offline_write")
    data class OfflineWrite(override val id: Int, val state: String) : Request

    @Serializable
    @SerialName("offline_delete")
    data class OfflineDelete(override val id: Int, val youtubeId: String) : Request

    @Serializable
    @SerialName("offline_clear")
    data class OfflineClear(override val id: Int) : Request

    /** The complete list; what is not in it any more is not loaded. */
    @Serializable
    @SerialName("offline_download")
    data class OfflineDownload(override val id: Int, val tracks: List<Download>) : Request
}

/** null for a message of a newer page. */
fun readPageMessage(text: String): PageMessage? = try {
    AppJson.decodeFromString<PageMessage>(text)
} catch (_: IllegalArgumentException) {
    null
}

fun appMessage(type: String, build: JsonObjectBuilder.() -> Unit = {}): String = buildJsonObject {
    put("type", type)
    build()
}.toString()

fun JsonObjectBuilder.putState(state: PlayerState) {
    put("index", state.index)
    put("trackId", state.trackId)
    put("playing", state.playing)
    put("positionMs", state.positionMs)
    put("durationMs", state.durationMs)
    put("waiting", state.waiting)
}
