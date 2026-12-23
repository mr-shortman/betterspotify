package app.betterspotify

import android.app.Application
import android.content.SharedPreferences
import android.os.SystemClock
import android.webkit.CookieManager
import androidx.core.content.edit
import androidx.media3.exoplayer.ExoPlayer
import app.betterspotify.net.Api
import app.betterspotify.offline.Downloads
import app.betterspotify.offline.OfflineFiles
import app.betterspotify.player.PlayOutbox
import app.betterspotify.player.PlayerCore
import app.betterspotify.player.ServiceLink
import app.betterspotify.player.SessionPlayer
import app.betterspotify.session.BackgroundParty
import app.betterspotify.session.BackgroundSession
import app.betterspotify.session.HttpSessionApi
import java.io.File
import java.security.SecureRandom
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch

/** Everything that lives as long as the process, no matter whether the window is open. */
class App : Application() {
    val scope: CoroutineScope = MainScope()

    /** One per process. The page uses the same one, so the server sees a single device. */
    val clientId: String = ByteArray(16).also(SecureRandom()::nextBytes).joinToString("") { "%02x".format(it) }

    private val settings: SharedPreferences by lazy { getSharedPreferences("settings", MODE_PRIVATE) }

    /** `https://host`, the only place this app talks to. */
    var server: String?
        get() = settings.getString(SERVER, null)
        set(value) = settings.edit { putString(SERVER, value) }

    /** Who is logged in, as the page said last. */
    var userId: Long?
        get() = if (settings.contains(USER)) settings.getLong(USER, 0) else null
        set(value) = settings.edit { if (value == null) remove(USER) else putLong(USER, value) }

    /** The switch of the page: this app uses no network and plays its downloads. Kept, because it counts before there is a page. */
    val offlineMode: Boolean get() = offline ?: settings.getBoolean(OFFLINE, false).also { offline = it }

    /** Asked for every request, on many threads. */
    @Volatile
    private var offline: Boolean? = null

    val api: Api by lazy {
        Api({ server }, { server?.let { CookieManager.getInstance().getCookie(it) } }, clientId, ::offlineMode)
    }
    val plays: PlayOutbox by lazy {
        PlayOutbox(File(filesDir, "plays.json"), { userId }, { path, body -> api.send("POST", path, body) })
    }
    val files: OfflineFiles by lazy { OfflineFiles(File(filesDir, "offline")) }
    val downloads: Downloads by lazy { Downloads(this, files, scope, ::offlineMode) }
    val service: ServiceLink by lazy { ServiceLink(this) }
    private val sessionPlayers: Map<ExoPlayer, SessionPlayer> by lazy {
        core.players.associateWith { SessionPlayer(core, it) }
    }

    /** What the notification shows; another one after every crossfade (`PlayerCore.onSwap`). */
    val sessionPlayer: SessionPlayer get() = sessionPlayers.getValue(core.exo)
    val core: PlayerCore by lazy {
        PlayerCore(this, api, files, plays, scope, ::offlineMode).apply {
            addListener { if (it.state.playing) service.hold() }
        }
    }
    val background: BackgroundSession by lazy {
        BackgroundSession(core, HttpSessionApi(api, clientId), scope, SystemClock::elapsedRealtime, ::letGo)
    }
    val backgroundParty: BackgroundParty by lazy {
        BackgroundParty(core, HttpSessionApi(api, clientId), scope, SystemClock::elapsedRealtime, ::letGo)
    }

    fun setOfflineMode(on: Boolean) {
        val changed = on != offlineMode
        offline = on
        settings.edit { putBoolean(OFFLINE, on) }
        if (on && changed) {
            api.cancelAll()
            downloads.pause()
            core.connectionForbidden()
        }
        if (on) return
        if (changed) downloads.resume()
        scope.launch { plays.sendWaiting() }
    }

    /** Nothing to play any more: no notification, no service, no session. */
    fun letGo() {
        background.stop()
        backgroundParty.stop()
        core.clear()
        service.release()
    }

    /** Another server: nothing of the old one stays. */
    fun forgetServer() {
        letGo()
        downloads.clear()
        plays.clear()
        CookieManager.getInstance().removeAllCookies(null)
        server = null
        userId = null
    }

    private companion object {
        const val SERVER = "server"
        const val USER = "user"
        const val OFFLINE = "offline_mode"
    }
}
