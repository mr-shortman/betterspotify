package app.betterspotify

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.net.toUri
import androidx.core.view.WindowCompat
import app.betterspotify.player.PlayerRole
import app.betterspotify.ui.AppTheme
import app.betterspotify.ui.LoginScreen
import app.betterspotify.ui.MainScreen
import app.betterspotify.ui.extractLink
import kotlin.math.roundToInt

/** The window. Everything that goes on without it lives in [App]. */
class MainActivity : ComponentActivity() {
    private val app get() = application as App
    private val notifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) {}

    /** What another app shared and the search has not taken yet. */
    private var link by mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) window.isNavigationBarContrastEnforced = false
        app.open()
        if (savedInstanceState == null) link = sharedLink(intent)
        setContent {
            val account = app.account
            val theme = account?.me?.theme ?: "system"
            val dark = if (theme == "system") isSystemInDarkTheme() else theme == "dark"
            SideEffect {
                WindowCompat.getInsetsController(window, window.decorView).run {
                    isAppearanceLightStatusBars = !dark
                    isAppearanceLightNavigationBars = !dark
                }
            }
            if (account == null) {
                LoginScreen(app)
            } else {
                AppTheme(account.me.color, theme, account.player.current?.coverColor) {
                    MainScreen(account, link, { link = null }, ::browse, ::askForNotifications)
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        sharedLink(intent)?.let { link = it }
    }

    override fun onStart() {
        super.onStart()
        app.account?.appeared()
    }

    override fun onStop() {
        app.account?.disappeared()
        super.onStop()
    }

    /** "Share → betterspotify". */
    private fun sharedLink(intent: Intent?): String? {
        if (intent?.action != Intent.ACTION_SEND) return null
        val text = intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty()
        val found = extractLink(text) ?: extractLink(intent.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty())
        if (found == null) app.account?.say(R.string.no_link)
        return found
    }

    /** While another device plays, the buttons of the phone set the volume of that one. */
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        val step = when (keyCode) {
            KeyEvent.KEYCODE_VOLUME_UP -> VOLUME_STEP
            KeyEvent.KEYCODE_VOLUME_DOWN -> -VOLUME_STEP
            else -> return super.onKeyDown(keyCode, event)
        }
        val account = app.account ?: return super.onKeyDown(keyCode, event)
        val target = account.player.target?.takeIf { account.player.role == PlayerRole.REMOTE }
        val volume = target?.volume ?: return super.onKeyDown(keyCode, event)
        val next = (volume + step).coerceIn(0f, 1f)
        account.sync.setVolume(next)
        account.say(R.string.volume_of, target.name, (next * 100).roundToInt())
        return true
    }

    private fun browse(url: String) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, url.toUri()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: ActivityNotFoundException) {
            app.account?.say(R.string.no_browser)
        }
    }

    /** For the progress of the downloads; the player shows itself without it. */
    private fun askForNotifications() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val permission = Manifest.permission.POST_NOTIFICATIONS
        if (checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) notifications.launch(permission)
    }

    private companion object {
        const val VOLUME_STEP = 0.05f
    }
}
