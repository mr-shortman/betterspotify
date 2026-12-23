package app.betterspotify.web

import android.annotation.SuppressLint
import android.net.Uri
import android.os.Build
import android.os.storage.StorageManager
import android.provider.Settings
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import app.betterspotify.App
import app.betterspotify.BuildConfig
import app.betterspotify.net.originOf
import app.betterspotify.player.Cause
import app.betterspotify.player.Change
import app.betterspotify.player.PlayerState
import app.betterspotify.player.Wanted
import app.betterspotify.session.Handover
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * The connection between the page and the app. Chromium itself makes sure that only the main frame of [origin] sees it:
 * both the object and the script are bound to that origin.
 *
 * While the window is visible the page is in charge: it holds the session with the server and tells the player what to
 * do. When it is hidden, `suspend` ends that and [app]'s background session takes over; `resume` gives it back.
 */
class WebBridge(private val app: App, private val origin: String, private val window: Window) {
    interface Window {
        fun leave()
        fun useLightTheme(light: Boolean)
        fun changeServer()
        fun askForNotifications()
    }

    private val core = app.core
    private var page: JavaScriptReplyProxy? = null
    private var registration = ""
    private var ack = 0
    private var visible = true

    /** Runs when the page does not answer `suspend`. */
    private var patience: Job? = null
    private val onChange: (Change) -> Unit = ::tell

    @SuppressLint("RequiresFeature")
    fun attach(view: WebView) {
        if (!SUPPORTED) return
        WebViewCompat.addDocumentStartJavaScript(view, "window.$CONFIG = ${config()};", setOf(origin))
        WebViewCompat.addWebMessageListener(view, OBJECT, setOf(origin)) { _, message, source, mainFrame, reply ->
            if (mainFrame && isOwn(source)) receive(message, reply)
        }
        core.addListener(onChange)
        core.onTick = { if (visible) send("tick") { putState(it) } }
        core.onMissing = { send("offline_missing") { put("youtubeId", it) } }
        app.downloads.onSaved = { youtubeId, bytes ->
            send("offline_saved") {
                put("youtubeId", youtubeId)
                put("bytes", bytes)
            }
        }
        app.downloads.onStatus = { send("offline_status") { put("status", it.name.lowercase()) } }
    }

    fun detach() {
        page = null
        core.removeListener(onChange)
        core.onTick = null
        core.onMissing = null
        app.downloads.onSaved = null
        app.downloads.onStatus = null
    }

    /** The page is gone or loads again; until its `hello` nobody listens. */
    fun pageGone() {
        page = null
    }

    val connected: Boolean get() = page != null

    private fun isOwn(source: Uri) = originOf(source.toString()) == origin

    private fun config(): String = buildJsonObject {
        put("protocols", buildJsonArray { PROTOCOLS.forEach { add(it) } })
        put("features", buildJsonArray { FEATURES.forEach { add(it) } })
        put("appVersion", BuildConfig.VERSION_NAME)
        put("clientId", app.clientId)
        // "Anna's Pixel", as set in the system settings.
        put("deviceName", Settings.Global.getString(app.contentResolver, Settings.Global.DEVICE_NAME) ?: Build.MODEL)
    }.toString()

    // --- the window --------------------------------------------------------------------------------------

    fun hidden() {
        visible = false
        if (page == null) return handOver(Handover())
        send("suspend")
        patience?.cancel()
        patience = app.scope.launch {
            delay(PATIENCE_MS)
            handOver(Handover())
        }
    }

    fun shown() {
        visible = true
        patience?.cancel()
        // Without a page the background session goes on until the new one says hello.
        if (page != null) giveBack("resume")
    }

    fun back() {
        if (page != null) send("back") else window.leave()
    }

    private fun handOver(session: Handover) {
        patience?.cancel()
        if (visible || registration.isEmpty() || core.entries.isEmpty()) return
        if (session.party) app.backgroundParty.start(registration, session.offsetMs) else app.background.start(session, registration)
    }

    private fun giveBack(type: String) {
        val unsent = app.background.stop()
        app.backgroundParty.stop()
        send(type) {
            putState(core.state)
            put("volume", core.volume)
            put("unsent", unsent)
            put("downloads", app.downloads.status.name.lowercase())
        }
    }

    // --- from the page -------------------------------------------------------------------------------------

    private fun receive(message: WebMessageCompat, reply: JavaScriptReplyProxy) {
        if (message.type != WebMessageCompat.TYPE_STRING) return
        val content = readPageMessage(message.data ?: return) ?: return
        if (content is PageMessage.Hello) {
            if (content.protocol !in PROTOCOLS) return
            page = reply
            ack = 0
            giveBack("welcome")
            return
        }
        // Only a page that has said hello, and only the current one.
        if (page == null) return
        page = reply
        when (content) {
            is PageMessage.Hello -> Unit
            is PageMessage.Registration -> registration = content.query
            is PageMessage.Player -> {
                if (!visible) return
                ack = content.seq
                core.show(content.wanted())
            }
            is PageMessage.Release -> {
                if (!visible) return
                ack = content.seq
                app.letGo()
            }
            is PageMessage.PageHandover -> handOver(content.session)
            PageMessage.Leave -> window.leave()
            is PageMessage.Theme -> window.useLightTheme(content.light)
            is PageMessage.OfflineMode -> {
                app.userId = content.userId
                app.setOfflineMode(content.on)
            }
            PageMessage.ChangeServer -> window.changeServer()
            is PageMessage.Request -> app.scope.launch { answer(content) }
        }
    }

    private fun PageMessage.Player.wanted() =
        Wanted(queue, index, playing, positionMs, repeat, volume.coerceIn(0f, 1f), normalize, crossfadeMs, takeover, party)

    private suspend fun answer(request: PageMessage.Request) {
        val result = try {
            when (request) {
                is PageMessage.OfflineRead -> withContext(Dispatchers.IO) {
                    val state = app.files.readState()
                    val stored = app.files.stored()
                    buildJsonObject {
                        put("state", state)
                        put("stored", buildJsonObject { stored.forEach { (id, bytes) -> put(id, bytes) } })
                        val storage = app.getSystemService(StorageManager::class.java)
                        put("freeBytes", storage.getAllocatableBytes(StorageManager.UUID_DEFAULT))
                    }
                }
                is PageMessage.OfflineWrite -> withContext(Dispatchers.IO) {
                    app.files.writeState(request.state)
                    JsonNull
                }
                is PageMessage.OfflineDelete -> withContext(Dispatchers.IO) {
                    app.files.delete(request.youtubeId)
                    JsonNull
                }
                is PageMessage.OfflineClear -> {
                    app.downloads.clear()
                    JsonNull
                }
                is PageMessage.OfflineDownload -> {
                    if (request.tracks.isNotEmpty()) window.askForNotifications()
                    JsonPrimitive(app.downloads.want(request.tracks).name.lowercase())
                }
            }
        } catch (_: IOException) {
            send("result") {
                put("id", request.id)
                put("ok", false)
            }
            return
        }
        send("result") {
            put("id", request.id)
            put("ok", true)
            put("value", result)
        }
    }

    // --- to the page ----------------------------------------------------------------------------------------

    private fun tell(change: Change) {
        if (!visible) return
        send("player") {
            put("cause", change.cause.name.lowercase())
            put("jumped", change.jumped)
            put("failed", change.failed)
            put("interruption", change.interruption?.name?.lowercase())
            putState(change.state)
        }
    }

    @SuppressLint("RequiresFeature")
    private fun send(type: String, build: JsonObjectBuilder.() -> Unit = {}) {
        page?.postMessage(
            appMessage(type) {
                put("ack", ack)
                build()
            },
        )
    }

    companion object {
        /** Set before any script of the page runs, so that the page knows from the start where it is. */
        private const val CONFIG = "betterspotifyApp"
        private const val OBJECT = "betterspotifyBridge"
        private const val PATIENCE_MS = 1000L

        val SUPPORTED: Boolean
            get() = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
                WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
    }
}
