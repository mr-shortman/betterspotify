package app.homejam.update

import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageInstaller.SessionParams
import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock
import android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES
import androidx.annotation.StringRes
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.net.toUri
import app.homejam.App
import app.homejam.BuildConfig
import app.homejam.R
import app.homejam.net.AndroidApp
import app.homejam.net.Api
import app.homejam.net.ApiException
import app.homejam.net.await
import app.homejam.net.get
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Request

/**
 * Updates the app with the file the server has (`api/apps.py`). The system installs it, and only when it has the package
 * and the key of this app. The debug app is another package, so it never finds one.
 */
class AppUpdate(private val app: App, private val api: Api, private val scope: CoroutineScope) {
    sealed interface State {
        data object Idle : State
        data class Loading(val percent: Int) : State
        data object Installing : State
        data class Failed(@param:StringRes val text: Int) : State
    }

    /** A version newer than this one. */
    var offer by mutableStateOf<AndroidApp?>(null)
        private set
    var state by mutableStateOf<State>(State.Idle)
        private set

    /** The question of the system, when it asks before it installs. */
    private var question by mutableStateOf<Intent?>(null)
    private var checkedAt: Long? = null

    val isBusy: Boolean get() = state is State.Loading || (state is State.Installing && question == null)

    /** Whether the user allowed this app to install one. */
    val isAllowed: Boolean get() = app.packageManager.canRequestPackageInstalls()

    /** The window is there: goes on after the permission, and looks for a new version from time to time. */
    fun appeared() {
        UpdateReceiver.hide(app)
        val goesOn = System.currentTimeMillis() - app.settings.updateAskedAt in 0..PERMISSION_MS && isAllowed
        val last = checkedAt
        if (!goesOn && last != null && SystemClock.elapsedRealtime() - last < CHECK_EVERY_MS) return
        scope.launch {
            try {
                check()
            } catch (_: IOException) {
                return@launch
            }
            if (goesOn) start()
        }
    }

    /** Throws when the server cannot be asked. */
    suspend fun check() {
        val found = newest()
        if (!isBusy) offer = found
    }

    private suspend fun newest(): AndroidApp? {
        val newest: AndroidApp? = try {
            api.get("/api/apps/android")
        } catch (e: ApiException) {
            // An older server does not know the question.
            if (e.status == NOT_FOUND) null else throw e
        }
        checkedAt = SystemClock.elapsedRealtime()
        return newest?.takeIf { it.versionCode > BuildConfig.VERSION_CODE && !BuildConfig.DEBUG }
    }

    /** Another server may have another version. */
    fun forget() {
        offer = null
        checkedAt = null
        if (!isBusy) state = State.Idle
    }

    fun start() {
        if (offer == null || isBusy) return
        val asked = question
        if (asked != null) return ask(asked)
        if (!isAllowed) return askForPermission()
        app.settings.updateAskedAt = 0
        state = State.Loading(0)
        scope.launch {
            try {
                // The server may have got another file since the hint appeared.
                val wanted = newest()
                offer = wanted
                if (wanted == null) state = State.Idle else install(wanted)
            } catch (_: IOException) {
                state = State.Failed(R.string.update_failed)
            }
        }
    }

    private fun askForPermission() {
        app.settings.updateAskedAt = System.currentTimeMillis()
        val page = Intent(ACTION_MANAGE_UNKNOWN_APP_SOURCES, "package:${app.packageName}".toUri())
        try {
            app.startActivity(page.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: ActivityNotFoundException) {
            state = State.Failed(R.string.update_failed)
        }
    }

    private suspend fun install(wanted: AndroidApp) {
        val installer = app.packageManager.packageInstaller
        val session = withContext(Dispatchers.IO) {
            // Of an attempt that was interrupted.
            for (old in installer.mySessions) installer.close(old.sessionId)
            val params = SessionParams(SessionParams.MODE_FULL_INSTALL)
            params.setAppPackageName(app.packageName)
            params.setSize(wanted.sizeBytes)
            params.setInstallReason(PackageManager.INSTALL_REASON_USER)
            // An app may update itself without another question.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                params.setRequireUserAction(SessionParams.USER_ACTION_NOT_REQUIRED)
            }
            installer.createSession(params)
        }
        try {
            val request = Request.Builder().url(api.url("/api/apps/android/file")).build()
            api.client.newCall(request).await { response ->
                if (!response.isSuccessful) throw ApiException(response.code, "http_error")
                installer.openSession(session).use { open ->
                    open.openWrite("homejam.apk", 0, wanted.sizeBytes).use { file ->
                        copy(response.body.byteStream(), file, wanted.sizeBytes)
                        open.fsync(file)
                    }
                }
            }
            state = State.Installing
            // The process ends without a goodbye.
            app.account?.sync?.saveLocal()
            app.settings.updatingTo = wanted.versionCode
            withContext(Dispatchers.IO) { installer.openSession(session).use { it.commit(answer(session)) } }
        } catch (e: IOException) {
            installer.close(session)
            throw e
        } catch (e: SecurityException) {
            // The permission was taken away meanwhile.
            installer.close(session)
            throw IOException(e)
        }
    }

    private fun PackageInstaller.close(session: Int) {
        try {
            abandonSession(session)
        } catch (_: SecurityException) {
            // It is gone already.
        }
    }

    private fun copy(from: InputStream, to: OutputStream, size: Long) {
        val buffer = ByteArray(BUFFER)
        var done = 0L
        while (true) {
            val count = from.read(buffer)
            if (count < 0) break
            to.write(buffer, 0, count)
            done += count
            val percent = (done * 100 / size.coerceAtLeast(1)).toInt().coerceAtMost(100)
            if (state != State.Loading(percent)) state = State.Loading(percent)
        }
        if (done != size) throw IOException("The file has $done instead of $size bytes")
    }

    /** The system writes its answer into the intent. */
    private fun answer(session: Int) = PendingIntent.getBroadcast(
        app, session, Intent(app, UpdateReceiver::class.java).setAction(UpdateReceiver.ANSWER),
        PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0,
    ).intentSender

    /** What the system says about the installation. After a success this process is gone. */
    fun answered(status: Int, question: Intent?) {
        this.question = null
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> if (question != null) ask(question)
            PackageInstaller.STATUS_SUCCESS, PackageInstaller.STATUS_FAILURE_ABORTED -> state = State.Idle
            PackageInstaller.STATUS_FAILURE_STORAGE -> state = State.Failed(R.string.update_no_space)
            PackageInstaller.STATUS_FAILURE_CONFLICT, PackageInstaller.STATUS_FAILURE_INCOMPATIBLE ->
                state = State.Failed(R.string.update_other_key)
            else -> state = State.Failed(R.string.update_failed)
        }
    }

    /** It may come while the app is in the background, where nothing may open: then the button asks again. */
    private fun ask(question: Intent) {
        this.question = question
        state = State.Installing
        app.startActivity(question.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    private companion object {
        const val CHECK_EVERY_MS = 3_600_000L
        const val PERMISSION_MS = 600_000L
        const val NOT_FOUND = 404
        const val BUFFER = 64 * 1024
    }
}
