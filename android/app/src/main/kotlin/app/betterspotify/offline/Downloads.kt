package app.betterspotify.offline

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.system.ErrnoException
import android.system.OsConstants
import androidx.core.app.NotificationCompat
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import app.betterspotify.App
import app.betterspotify.MainActivity
import app.betterspotify.R
import app.betterspotify.net.ApiException
import app.betterspotify.net.await
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import okhttp3.Request

/** As `OfflineStatus` in the web app. */
enum class DownloadStatus { IDLE, SYNCING, PAUSED, FULL }

/**
 * Downloads that go on when the app is closed. The page says which tracks should be here; WorkManager loads
 * them one by one, waits for the network and starts again after a restart of the phone.
 */
class Downloads(
    private val context: Context,
    private val files: OfflineFiles,
    private val scope: CoroutineScope,
    private val offlineMode: () -> Boolean,
) {
    private val work get() = WorkManager.getInstance(context)

    /** For the open page; the files themselves are the truth. */
    var onSaved: ((youtubeId: String, bytes: Long) -> Unit)? = null
    var onStatus: ((DownloadStatus) -> Unit)? = null

    var status = DownloadStatus.IDLE
        private set

    fun want(tracks: List<Download>): DownloadStatus {
        files.writeWanted(tracks)
        return go()
    }

    private fun go(): DownloadStatus {
        val missing = files.missing().isNotEmpty()
        status = when {
            !missing -> DownloadStatus.IDLE
            offlineMode() -> DownloadStatus.PAUSED
            else -> DownloadStatus.SYNCING
        }
        if (status == DownloadStatus.SYNCING) scope.launch { start() }
        return status
    }

    /** The offline mode begins. */
    fun pause() {
        work.cancelUniqueWork(WORK)
        report(if (files.missing().isEmpty()) DownloadStatus.IDLE else DownloadStatus.PAUSED)
    }

    /** The offline mode is over. */
    fun resume() {
        report(go())
    }

    private suspend fun start() {
        val running = work.getWorkInfosForUniqueWorkFlow(WORK).first().any { it.state == WorkInfo.State.RUNNING }
        val request = OneTimeWorkRequestBuilder<DownloadWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.LINEAR, 30, TimeUnit.SECONDS)
            .build()
        // A running one reads the list again after every track; the one behind it catches what it no longer saw.
        val policy = if (running) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.REPLACE
        work.enqueueUniqueWork(WORK, policy, request)
    }

    fun clear() {
        work.cancelUniqueWork(WORK)
        files.clear()
        status = DownloadStatus.IDLE
    }

    fun report(next: DownloadStatus) = scope.launch {
        status = next
        onStatus?.invoke(next)
    }

    fun saved(youtubeId: String) = scope.launch {
        files.stored()[youtubeId]?.let { onSaved?.invoke(youtubeId, it) }
    }

    private companion object {
        const val WORK = "downloads"
    }
}

class DownloadWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    private val app = context.applicationContext as App
    private val files = app.files

    override suspend fun doWork(): Result {
        // `Downloads.resume` starts it again.
        if (app.offlineMode) return Result.success()
        val skipped = mutableSetOf<String>()
        while (true) {
            val missing = files.missing()
            val next = missing.firstOrNull { it.youtubeId !in skipped } ?: break
            app.downloads.report(DownloadStatus.SYNCING)
            show(files.readWanted().size - missing.size, files.readWanted().size)
            try {
                load(next)
                app.downloads.saved(next.youtubeId)
            } catch (_: ApiException) {
                skipped += next.youtubeId
            } catch (e: IOException) {
                if (isFull(e)) {
                    app.downloads.report(DownloadStatus.FULL)
                    return Result.failure()
                }
                if (app.offlineMode) return Result.success()
                if (!app.api.isReachable()) {
                    app.downloads.report(DownloadStatus.PAUSED)
                    return Result.retry()
                }
                skipped += next.youtubeId
            }
        }
        app.downloads.report(DownloadStatus.IDLE)
        return Result.success()
    }

    private suspend fun load(track: Download) {
        fetch("/api/tracks/${track.id}/stream?v=${track.youtubeId}") { write ->
            files.saveAudio(track.youtubeId, write)
        }
        if (!track.hasCover) return
        for (size in OfflineFiles.COVER_SIZES) {
            try {
                fetch("/api/covers/${track.youtubeId}?size=$size") { write ->
                    files.saveCover(track.youtubeId, size, write)
                }
            } catch (e: IOException) {
                // Covers are optional, unless there is no room for them.
                if (isFull(e)) throw e
            }
        }
    }

    private suspend fun fetch(path: String, save: ((File) -> Unit) -> Unit) {
        app.api.client.newCall(Request.Builder().url(app.api.url(path)).build()).await { response ->
            if (!response.isSuccessful) throw ApiException(response.code, "http_error")
            save { file -> file.outputStream().use { response.body.byteStream().copyTo(it) } }
        }
    }

    private fun isFull(error: IOException): Boolean =
        generateSequence<Throwable>(error) { it.cause }.any { it is ErrnoException && it.errno == OsConstants.ENOSPC }

    private suspend fun show(done: Int, total: Int) {
        try {
            setForeground(foregroundInfo(done, total))
        } catch (_: IllegalStateException) {
            // Started again while the app is in the background: Android allows a few minutes without a notification.
        }
    }

    override suspend fun getForegroundInfo(): ForegroundInfo = foregroundInfo(0, 0)

    private fun foregroundInfo(done: Int, total: Int): ForegroundInfo {
        val context = applicationContext
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.downloads_channel), NotificationManager.IMPORTANCE_LOW),
        )
        val open = Intent(context, MainActivity::class.java)
        val notification = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(context.getString(R.string.downloads_title))
            .setContentText(context.getString(R.string.downloads_progress, done, total))
            .setProgress(total, done, total == 0)
            .setContentIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE))
            .setOngoing(true)
            .setSilent(true)
            .build()
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ForegroundInfo(NOTIFICATION, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            ForegroundInfo(NOTIFICATION, notification)
        }
    }

    private companion object {
        const val CHANNEL = "downloads"
        const val NOTIFICATION = 2000
    }
}
