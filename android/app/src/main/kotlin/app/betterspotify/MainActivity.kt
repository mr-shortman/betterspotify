package app.betterspotify

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.inputmethod.EditorInfo
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.addCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.isVisible
import androidx.webkit.WebViewCompat
import app.betterspotify.net.originOf
import app.betterspotify.web.PageClient
import app.betterspotify.web.WebBridge
import kotlinx.coroutines.launch

/** The window: the web app of the server, and before that the question where the server is. */
class MainActivity : ComponentActivity(), WebBridge.Window, PageClient.Window {
    private val app get() = application as App
    private lateinit var root: FrameLayout
    private var web: WebView? = null
    private var bridge: WebBridge? = null
    private var pickedFiles: ValueCallback<Array<Uri>>? = null

    private val filePicker = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        pickedFiles?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
        pickedFiles = null
    }
    private val notifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) {}

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        setContentView(R.layout.main)
        root = findViewById(R.id.root)
        applyInsets()
        onBackPressedDispatcher.addCallback(this) {
            val bridge = bridge
            when {
                bridge == null -> leave()
                !panel().isVisible -> bridge.back()
                // "Change server" was not meant; without a connection there is no page to go back to.
                bridge.connected -> panel().isVisible = false
                else -> leave()
            }
        }
        connectPanel()
        if (app.server == null) askForServer() else open(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (app.server != null && sharedPath(intent) != null) open(intent)
    }

    override fun onStart() {
        super.onStart()
        bridge?.shown()
    }

    override fun onStop() {
        bridge?.hidden()
        CookieManager.getInstance().flush()
        super.onStop()
    }

    override fun onDestroy() {
        closePage()
        super.onDestroy()
    }

    // --- the page ----------------------------------------------------------------------------------------

    private fun open(intent: Intent?) {
        val server = app.server ?: return
        panel().isVisible = false
        val view = web ?: createPage(server)
        view.loadUrl(server + (sharedPath(intent) ?: "/"))
    }

    /** "Share → betterspotify", the same address the web app registers as its share target. */
    private fun sharedPath(intent: Intent?): String? {
        if (intent?.action != Intent.ACTION_SEND) return null
        val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: return null
        return Uri.Builder().path("/share")
            .appendQueryParameter("title", intent.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty())
            .appendQueryParameter("text", text)
            .build().toString()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createPage(server: String): WebView {
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        val view = WebView(this)
        view.setBackgroundColor(getColor(R.color.canvas))
        with(view.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            userAgentString += " betterspotify-android/${BuildConfig.VERSION_NAME}"
        }
        val client = PageClient(server, app.files, this)
        view.webViewClient = client
        client.watchServiceWorker()
        view.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView,
                callback: ValueCallback<Array<Uri>>,
                parameters: FileChooserParams,
            ): Boolean {
                pickedFiles?.onReceiveValue(null)
                pickedFiles = callback
                return try {
                    filePicker.launch(parameters.createIntent())
                    true
                } catch (_: ActivityNotFoundException) {
                    pickedFiles = null
                    false
                }
            }
        }
        bridge = WebBridge(app, server, this).also { it.attach(view) }
        root.addView(view, 0, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        web = view
        return view
    }

    private fun closePage() {
        bridge?.detach()
        bridge = null
        web?.let {
            root.removeView(it)
            it.destroy()
        }
        web = null
    }

    override fun pageStarted() {
        bridge?.pageGone()
    }

    override fun pageFailed() {
        bridge?.pageGone()
        showPanel(R.string.error_title, app.server.orEmpty(), R.string.error_retry, R.string.error_change)
    }

    /** Android took the memory of the page. The music does not need it. */
    override fun pageCrashed() {
        closePage()
        open(null)
    }

    override fun openOutside(address: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, address).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: ActivityNotFoundException) {
            // No app for this link.
        }
    }

    override fun leave() {
        moveTaskToBack(true)
    }

    override fun useLightTheme(light: Boolean) {
        // The status bar lies on a dark strip in both themes.
        WindowCompat.getInsetsController(window, root).isAppearanceLightNavigationBars = light
    }

    override fun askForNotifications() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val permission = Manifest.permission.POST_NOTIFICATIONS
        if (checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) notifications.launch(permission)
    }

    // --- insets --------------------------------------------------------------------------------------------

    /** Since version 136 a WebView hands the system bars to the page (`safe-area-inset`); older ones get a margin. */
    private fun applyInsets() {
        val version = WebViewCompat.getCurrentWebViewPackage(this)?.versionName?.substringBefore('.')?.toIntOrNull() ?: 0
        val bars = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
        val keyboard = WindowInsetsCompat.Type.ime()
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val keyboardInset = insets.getInsets(keyboard)
            val barInsets = insets.getInsets(bars)
            val left = if (version >= SAFE_AREA_VERSION) Insets.NONE else barInsets
            view.setPadding(left.left, left.top, left.right, maxOf(left.bottom, keyboardInset.bottom))
            val typing = keyboardInset.bottom > 0
            val forPage = when {
                version < SAFE_AREA_VERSION -> Insets.NONE
                typing -> Insets.of(barInsets.left, barInsets.top, barInsets.right, 0)
                else -> barInsets
            }
            findViewById<View>(R.id.panel).setPadding(forPage.left, forPage.top, forPage.right, forPage.bottom)
            WindowInsetsCompat.Builder(insets)
                .setInsets(keyboard, Insets.NONE)
                .setInsets(WindowInsetsCompat.Type.displayCutout(), Insets.NONE)
                .setInsets(WindowInsetsCompat.Type.systemBars(), forPage)
                .build()
        }
    }

    // --- address of the server -------------------------------------------------------------------------------

    private fun panel(): View = findViewById(R.id.panel)

    private fun showPanel(title: Int, text: String, button: Int, second: Int?) {
        panel().isVisible = true
        findViewById<TextView>(R.id.title).setText(title)
        findViewById<TextView>(R.id.text).text = text
        findViewById<TextView>(R.id.error).isVisible = false
        findViewById<EditText>(R.id.address).isVisible = second == null
        // The page shows the second step, the login (`auth/ServerStep.tsx`).
        findViewById<View>(R.id.steps).isVisible = second == null
        findViewById<Button>(R.id.primary).setText(button)
        with(findViewById<Button>(R.id.secondary)) {
            isVisible = second != null
            second?.let(::setText)
        }
    }

    private fun askForServer() {
        findViewById<EditText>(R.id.address).setText(app.server.orEmpty())
        showPanel(R.string.setup_title, getString(R.string.setup_text), R.string.setup_next, null)
    }

    private fun connectPanel() {
        val address = findViewById<EditText>(R.id.address)
        findViewById<Button>(R.id.primary).setOnClickListener { if (address.isVisible) connect() else open(null) }
        findViewById<Button>(R.id.secondary).setOnClickListener { askForServer() }
        address.setOnEditorActionListener { _, action, event ->
            val done = action == EditorInfo.IME_ACTION_GO || event?.keyCode == KeyEvent.KEYCODE_ENTER
            if (done) connect()
            done
        }
    }

    private fun connect() {
        val error = findViewById<TextView>(R.id.error)
        val button = findViewById<Button>(R.id.primary)
        val server = originOf(findViewById<EditText>(R.id.address).text.toString())
        if (server == null) {
            error.setText(R.string.setup_invalid)
            error.isVisible = true
            return
        }
        error.isVisible = false
        button.isEnabled = false
        // Whoever connects wants the network. The page switches the offline mode on again if it is meant to be on.
        app.setOfflineMode(false)
        app.scope.launch {
            val reachable = app.api.isReachable(server)
            button.isEnabled = true
            if (!reachable) {
                error.setText(R.string.setup_unreachable)
                error.isVisible = true
                return@launch
            }
            if (server != app.server) {
                closePage()
                if (app.server != null) app.forgetServer()
                app.server = server
            }
            if (!isDestroyed) open(intent)
        }
    }

    override fun changeServer() = askForServer()

    private companion object {
        const val SAFE_AREA_VERSION = 136
    }
}
