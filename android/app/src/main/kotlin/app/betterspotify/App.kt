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

    val api: Api by lazy {
        Api({ server }, { server?.let { CookieManager.getInstance().getCookie(it) } }, clientId)
    }
    val files: OfflineFiles by lazy { OfflineFiles(File(filesDir, "offline")) }
    val downloads: Downloads by lazy { Downloads(this, files, scope) }
    val service: ServiceLink by lazy { ServiceLink(this) }
    private val sessionPlayers: Map<ExoPlayer, SessionPlayer> by lazy {
        core.players.associateWith { SessionPlayer(core, it) }
    }

    /** What the notification shows; another one after every crossfade (`PlayerCore.onSwap`). */
    val sessionPlayer: SessionPlayer get() = sessionPlayers.getValue(core.exo)
    val core: PlayerCore by lazy {
        PlayerCore(this, api, files, scope).apply {
            addListener { if (it.state.playing) service.hold() }
        }
    }
    val background: BackgroundSession by lazy {
        BackgroundSession(core, HttpSessionApi(api, clientId), scope, SystemClock::elapsedRealtime, ::letGo)
    }
    val backgroundParty: BackgroundParty by lazy {
        BackgroundParty(core, HttpSessionApi(api, clientId), scope, SystemClock::elapsedRealtime, ::letGo)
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
        CookieManager.getInstance().removeAllCookies(null)
        server = null
    }

    private companion object {
        const val SERVER = "server"
    }
}
