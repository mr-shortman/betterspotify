package app.betterspotify.player

import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.util.BitmapLoader
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.CacheBitmapLoader
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaController
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.SessionToken
import app.betterspotify.App
import app.betterspotify.MainActivity
import app.betterspotify.R
import app.betterspotify.net.Api
import app.betterspotify.net.MediaPath
import app.betterspotify.net.await
import app.betterspotify.offline.OfflineFiles
import com.google.common.util.concurrent.ListenableFuture
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.guava.future
import okhttp3.Request

/**
 * Keeps the app running while music plays, with the notification and the buttons of headphones. The player itself lives
 * in [App], so that it is there before and after the service.
 */
@OptIn(UnstableApi::class)
class PlaybackService : MediaSessionService() {
    private lateinit var session: MediaSession
    private val app get() = application as App

    override fun onCreate() {
        super.onCreate()
        app.open()
        val open = Intent(this, MainActivity::class.java)
        session = MediaSession.Builder(this, app.sessionPlayer)
            .setSessionActivity(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE))
            .setBitmapLoader(CacheBitmapLoader(CoverLoader(app.api, app.files, app.scope)))
            .setCallback(object : MediaSession.Callback {
                override fun onConnect(
                    session: MediaSession,
                    controller: MediaSession.ControllerInfo,
                ): MediaSession.ConnectionResult =
                    if (controller.isTrusted || controller.packageName == packageName) {
                        super.onConnect(session, controller)
                    } else {
                        MediaSession.ConnectionResult.reject()
                    }
            })
            .build()
        app.core.onSwap = { session.player = app.sessionPlayer }
        val notifications = DefaultMediaNotificationProvider(this)
        notifications.setSmallIcon(R.drawable.ic_notification)
        setMediaNotificationProvider(notifications)
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession = session

    /** Swiped away: music plays on, a paused player goes. */
    override fun onTaskRemoved(rootIntent: Intent?) {
        if (!app.core.playing) app.account?.dismissed()
    }

    override fun onDestroy() {
        app.core.onSwap = null
        session.release()
        super.onDestroy()
    }
}

/** Holds the service as long as there is something to play; Media3 brings it to the foreground when music starts. */
class ServiceLink(private val context: Context) {
    private var controller: ListenableFuture<MediaController>? = null

    fun hold() {
        if (controller != null) return
        val token = SessionToken(context, ComponentName(context, PlaybackService::class.java))
        controller = MediaController.Builder(context, token).buildAsync()
    }

    fun release() {
        controller?.let(MediaController::releaseFuture)
        controller = null
    }
}

/** Covers for the notification: the downloaded one, otherwise from the server with the login. */
@OptIn(UnstableApi::class)
private class CoverLoader(
    private val api: Api,
    private val files: OfflineFiles,
    private val scope: CoroutineScope,
) : BitmapLoader {
    override fun supportsMimeType(mimeType: String): Boolean = mimeType.startsWith("image/")

    override fun decodeBitmap(data: ByteArray): ListenableFuture<Bitmap> = scope.future(Dispatchers.IO) { decode(data) }

    override fun loadBitmap(uri: Uri): ListenableFuture<Bitmap> = scope.future(Dispatchers.IO) {
        val youtubeId = uri.lastPathSegment.orEmpty()
        val file = files.cover(youtubeId, SIZE)
        if (file != null) return@future decode(file.readBytes())
        val url = api.url(MediaPath.cover(youtubeId, SIZE))
        api.client.newCall(Request.Builder().url(url).build()).await {
            if (!it.isSuccessful) throw IOException("Cover: ${it.code}")
            decode(it.body.bytes())
        }
    }

    private fun decode(data: ByteArray): Bitmap =
        BitmapFactory.decodeByteArray(data, 0, data.size) ?: throw IOException("Not an image")

    private companion object {
        const val SIZE = 600
    }
}
