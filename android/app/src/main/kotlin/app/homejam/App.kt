package app.homejam

import android.app.Application
import android.os.Build
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.exoplayer.ExoPlayer
import app.homejam.net.Api
import app.homejam.net.Login
import app.homejam.net.request
import app.homejam.offline.AppPlace
import app.homejam.offline.Downloads
import app.homejam.offline.FolderPlace
import app.homejam.offline.OfflineFiles
import app.homejam.player.PlayerCore
import app.homejam.player.ServiceLink
import app.homejam.player.SessionPlayer
import app.homejam.player.StreamCache
import app.homejam.update.AppUpdate
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.crossfade
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Everything that lives as long as the process, no matter whether the window is open or somebody is logged in. */
class App : Application(), SingletonImageLoader.Factory {
    val scope: CoroutineScope = MainScope()

    /** One per process: the server tells the devices apart by it. */
    val clientId: String = Settings.randomId()
    val settings: Settings by lazy { Settings(this) }
    val offlineMode: Boolean get() = settings.offlineMode

    val api: Api by lazy { Api({ settings.server }, { settings.token }, clientId, ::offlineMode) }
    val files: OfflineFiles by lazy {
        val root = File(filesDir, "offline")
        val places = settings.songPlaces.map { if (it == AppPlace.ID) AppPlace(File(root, "audio")) else FolderPlace(this, it) }
        OfflineFiles(root, places) { settings.songPlaces = it }
    }
    val downloads: Downloads by lazy { Downloads(this, files, api, scope, ::offlineMode, settings::wifiOnly) }
    private val streams: StreamCache by lazy { StreamCache(this) }
    val answers: AnswerCache by lazy { AnswerCache(File(cacheDir, "answers")) }
    val update: AppUpdate by lazy { AppUpdate(this, api, scope) }
    val service: ServiceLink by lazy { ServiceLink(this) }
    val core: PlayerCore by lazy {
        PlayerCore(this, api, files, streams, scope, ::offlineMode) { account?.connectivity?.check() ?: api.isReachable() }.apply {
            listeners += { if (playing) service.hold() }
        }
    }
    private val sessionPlayers: Map<ExoPlayer, SessionPlayer> by lazy {
        core.players.associateWith { SessionPlayer(core, it) { account?.sync } }
    }

    /** What the notification shows; another one after every crossfade (`PlayerCore.onSwap`). */
    val sessionPlayer: SessionPlayer get() = sessionPlayers.getValue(core.exo)

    /** Who is logged in. */
    var account by mutableStateOf<Account?>(null)
        private set

    /** Whom to log in to: step 1 of the login finds it, null asks for it. */
    var server by mutableStateOf<String?>(null)
        private set

    /** The server ended the login. */
    var loggedOut by mutableStateOf(false)
        private set

    override fun onCreate() {
        super.onCreate()
        server = settings.server
        // Version 1 did not remember it: what is on this device came from the server it was connected to.
        if (settings.filesServer == null) settings.filesServer = settings.server
        scope.launch(Dispatchers.IO) {
            // The app was a window around the web app once, with a login of its own.
            File(applicationInfo.dataDir, "app_webview").deleteRecursively()
        }
    }

    override fun newImageLoader(context: PlatformContext): ImageLoader = ImageLoader.Builder(context)
        .components { add(OkHttpNetworkFetcherFactory(callFactory = { api.client })) }
        .crossfade(true)
        .build()

    /** The window or the service of the player starts; a download alone needs no account. */
    fun open() {
        val me = settings.me
        if (account != null || settings.token == null || me == null) return
        account = Account(this, me)
    }

    // --- login ---------------------------------------------------------------------------------------------

    /** Step 1. Whoever connects wants the network. */
    suspend fun connect(address: String) {
        settings.offlineMode = false
        val found = api.findServer(address)
        settings.server = found
        server = found
        loggedOut = false
    }

    fun askForServer() {
        server = null
        loggedOut = false
    }

    /** Step 2. */
    suspend fun logIn(username: String, password: String) {
        settings.offlineMode = false
        val login: Login = api.request("POST", "/api/auth/app-login", buildJsonObject {
            put("username", username)
            put("password", password)
            put("device_name", "${Build.MANUFACTURER} ${Build.MODEL}".take(DEVICE_NAME))
        })
        // Ids of users, tracks and playlists mean something else on another server.
        val last = settings.filesServer
        if (last != null && last != settings.server) {
            downloads.forget()
            sessions.deleteRecursively()
            settings.forgetLists()
        }
        settings.filesServer = settings.server
        settings.logIn(login.token, login.user)
        loggedOut = false
        account = Account(this, login.user).apply { appeared() }
    }

    val sessions: File get() = File(filesDir, "sessions")

    suspend fun logOut() {
        try {
            api.send("POST", "/api/auth/logout")
        } catch (_: IOException) {
            // The user leaves all the same; the login stays in the list of devices of the web app.
        }
        close()
    }

    /** Back to step 1. The old server may be gone, so nobody waits long for it. */
    suspend fun changeServer() {
        logOut()
        askForServer()
    }

    fun refused() {
        close()
        loggedOut = true
    }

    private fun close() {
        val closing = account ?: return
        account = null
        closing.close()
        update.forget()
        service.release()
        core.clear()
        downloads.close()
        answers.clear()
        scope.launch(Dispatchers.IO) { streams.clear() }
        settings.logOut()
        // Whoever logs in next needs the server.
        settings.offlineMode = false
        SingletonImageLoader.get(this).memoryCache?.clear()
    }

    private companion object {
        const val DEVICE_NAME = 50
    }
}
