package app.homejam.offline

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.system.ErrnoException
import android.system.OsConstants
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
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
import app.homejam.App
import app.homejam.MainActivity
import app.homejam.R
import app.homejam.net.ApiException
import app.homejam.net.ApiJson
import app.homejam.net.MediaPath
import app.homejam.net.Track
import app.homejam.net.Transport
import app.homejam.net.await
import java.io.IOException
import java.io.OutputStream
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import okhttp3.Request

/** Tag of a worker that only moves songs. */
private const val MOVE = "move"

enum class DownloadStatus { IDLE, SYNCING, PAUSED, WIFI, FULL, MOVING, UNREACHABLE }

/** Whether [error] means that there is no room left. */
fun isFull(error: IOException): Boolean =
    generateSequence<Throwable>(error) { it.cause }.any { it is ErrnoException && it.errno == OsConstants.ENOSPC }

/**
 * Music on this device: playlists, albums, single tracks and liked songs, kept in sync. [plan] says what should be here;
 * WorkManager loads it one by one, also when the app is closed, waits for the network and starts again after a restart of the
 * phone. Main thread only.
 */
class Downloads(
    private val context: Context,
    private val files: OfflineFiles,
    private val transport: Transport,
    private val scope: CoroutineScope,
    private val offlineMode: () -> Boolean,
    private val wifiOnly: () -> Boolean,
) {
    private val work get() = WorkManager.getInstance(context)

    /** The network counts the data, or there is none. The same question WorkManager asks for `UNMETERED`. */
    val waitsForWifi: Boolean
        get() = wifiOnly() && context.getSystemService(ConnectivityManager::class.java).isActiveNetworkMetered

    /** Null while nobody is logged in; the files stay, because they belong to the device. */
    var plan by mutableStateOf<OfflinePlan?>(null)
        private set

    /** Size in bytes of everything that is here, by YouTube id. */
    var stored by mutableStateOf(files.stored())
        private set
    var status by mutableStateOf(DownloadStatus.IDLE)
        private set

    /** The folder the songs lie in, null for the storage of the app. */
    var folder by mutableStateOf(folderName())
        private set

    private fun folderName(): String? = (files.place as? FolderPlace)?.name()

    /** One write after the other. */
    private val disk = Dispatchers.IO.limitedParallelism(1)
    private var refreshing = false
    private var refreshAgain = false
    private var refreshSoon: Job? = null

    /** Downloads belong to a user; somebody else starts empty. */
    fun open(userId: Long) {
        val saved = readPlan()
        plan = saved?.takeIf { it.userId == userId } ?: OfflinePlan(userId)
        if (saved == null || saved.userId != userId) files.clear()
        stored = files.stored()
        reconcile()
    }

    fun close() {
        work.cancelUniqueWork(WORK)
        refreshSoon?.cancel()
        refreshSoon = null
        plan = null
    }

    private fun readPlan(): OfflinePlan? = try {
        files.readState()?.let { ApiJson.decodeFromString<OfflinePlan>(it) }
    } catch (_: IllegalArgumentException) {
        null
    } catch (_: IOException) {
        null
    }

    fun has(track: Track): Boolean = track.youtubeId in stored

    class Progress(val done: Int, val total: Int) {
        val complete: Boolean get() = done >= total
    }

    /** How much of a downloaded list is there, or null when it is not downloaded. */
    fun progress(key: String): Progress? {
        val wanted = plan?.sources?.find { it.key == key }?.tracks?.filter(Track::isReady) ?: return null
        return Progress(wanted.count(::has), wanted.size)
    }

    fun add(source: OfflineSource) = change { it.with(source) }

    fun remove(key: String) = change { it.without(key) }

    fun removeAll() = change { it.copy(sources = emptyList()) }

    private fun change(edit: (OfflinePlan) -> OfflinePlan) {
        val next = edit(plan ?: return)
        if (next == plan) return
        plan = next
        reconcile()
    }

    /** Remembers the plan, deletes what no list wants any more and asks WorkManager for what is missing. */
    private fun reconcile() {
        scope.launch {
            val next = plan ?: return@launch
            val written = withContext(disk) {
                try {
                    files.rescan()
                    files.writeState(ApiJson.encodeToString(next))
                    val wanted = next.wanted
                    files.writeWanted(wanted.map { Download(it.id, it.youtubeId, it.cover) })
                    for (id in files.stored().keys - wanted.map(Track::youtubeId).toSet()) files.delete(id)
                    files.deleteCoversExcept(wanted.mapNotNull(Track::cover).toSet())
                    true
                } catch (_: IOException) {
                    false
                }
            }
            stored = files.stored()
            if (written) go() else status = DownloadStatus.FULL
        }
    }

    private fun go(again: Boolean = false) {
        showStatus()
        if (status in WORKING) scope.launch { start(again) }
    }

    private fun showStatus() {
        val missing = files.missing().isNotEmpty()
        status = when {
            !files.reachable -> DownloadStatus.UNREACHABLE
            files.hasToMove() -> DownloadStatus.MOVING
            !missing -> DownloadStatus.IDLE
            offlineMode() -> DownloadStatus.PAUSED
            waitsForWifi -> DownloadStatus.WIFI
            else -> DownloadStatus.SYNCING
        }
    }

    // --- where the songs lie ---------------------------------------------------------------------------------

    /** [picked] comes from the picker of the system. False when it cannot be used. */
    suspend fun useFolder(picked: Uri): Boolean = withContext(disk) {
        val known = { place: SongPlace -> place is FolderPlace && place.picked == picked }
        try {
            files.use(files.findPlace(known) ?: FolderPlace.create(context, picked))
            true
        } catch (_: IOException) {
            false
        }
    }.also { if (it) placeChanged() }

    /** The settings are open. */
    fun lookAgain() = reconcile()

    suspend fun useApp() {
        withContext(disk) { files.useApp() }
        placeChanged()
    }

    private fun placeChanged() {
        folder = folderName()
        stored = files.stored()
        // The new one behind a running worker sees the new place.
        work.cancelUniqueWork(WORK)
        go()
    }

    /** With [again] a running one ends, because it may use the wrong network. */
    private suspend fun start(again: Boolean) {
        val running = !again && work.getWorkInfosForUniqueWorkFlow(WORK).first().any { it.state == WorkInfo.State.RUNNING }
        // It reads the list again after every track.
        if (running && files.missing().isEmpty() && !files.hasToMove()) return
        val moves = files.hasToMove()
        val network = when {
            moves -> NetworkType.NOT_REQUIRED
            wifiOnly() -> NetworkType.UNMETERED
            else -> NetworkType.CONNECTED
        }
        val request = OneTimeWorkRequestBuilder<DownloadWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(network).build())
            .setBackoffCriteria(BackoffPolicy.LINEAR, 30, TimeUnit.SECONDS)
            .apply { if (moves) addTag(MOVE) }
            .build()
        // The one behind a running one catches what that no longer saw.
        val policy = if (running) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.REPLACE
        work.enqueueUniqueWork(WORK, policy, request)
    }

    /** The user allowed or forbade other networks than Wi-Fi. */
    fun networkChosen() = go(again = true)

    /** The offline mode begins. */
    fun pause() {
        work.cancelUniqueWork(WORK)
        go()
    }

    /** The offline mode is over. */
    fun resume() {
        go()
        refresh()
    }

    /** The file cannot be played: load it again. */
    fun lost(youtubeId: String) {
        stored = stored - youtubeId
        reconcile()
    }

    /** An import changes the library with every song. */
    fun refreshSoon() {
        if (refreshSoon != null) return
        refreshSoon = scope.launch {
            delay(SOON_MS)
            refreshSoon = null
            refresh()
        }
    }

    /** Gets the current tracks of every downloaded list. */
    fun refresh() {
        if (offlineMode() || plan?.sources.isNullOrEmpty()) return
        if (refreshing) {
            refreshAgain = true
            return
        }
        refreshing = true
        scope.launch {
            try {
                do {
                    refreshAgain = false
                    val fresh = plan?.sources.orEmpty().map { it to refreshed(it) }
                    // What the user removed meanwhile stays away.
                    plan = fresh.filter { (old) -> plan?.contains(old.key) == true }.fold(plan ?: return@launch) { plan, (old, new) ->
                        if (new == null) plan.without(old.key) else plan.with(new)
                    }
                } while (refreshAgain)
            } finally {
                refreshing = false
            }
            // Also tries again what failed before.
            reconcile()
        }
    }

    /** Null when it is gone, or not for this user any more. After any other trouble the list stays as it is. */
    private suspend fun refreshed(source: OfflineSource): OfflineSource? = try {
        source.refreshed(transport).takeUnless { it.isSingle && it.tracks.isEmpty() }
    } catch (e: ApiException) {
        source.takeUnless { e.status == 403 || e.status == 404 }
    } catch (_: IOException) {
        source
    }

    /** Another server: the ids mean something else there. */
    fun forget() {
        close()
        files.clear()
        stored = emptyMap()
        status = DownloadStatus.IDLE
    }

    // --- from the worker -------------------------------------------------------------------------------------

    fun report(next: DownloadStatus) = scope.launch { status = next }

    /** All songs are in the current place; what is missing needs the network. */
    fun moved() = scope.launch {
        stored = files.stored()
        go()
    }

    /** The network it may use is gone. WorkManager starts it again. */
    fun stopped() = scope.launch { showStatus() }

    fun saved(youtubeId: String) = scope.launch {
        files.stored()[youtubeId]?.let { stored = stored + (youtubeId to it) }
    }

    private companion object {
        const val WORK = "downloads"
        const val SOON_MS = 30_000L

        /** What the worker is there for; without Wi-Fi it waits. */
        val WORKING = setOf(DownloadStatus.SYNCING, DownloadStatus.WIFI, DownloadStatus.MOVING)
    }
}

class DownloadWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    private val app = context.applicationContext as App
    private val files = app.files

    override suspend fun doWork(): Result = try {
        if (files.hasToMove()) move() else loadMissing()
    } catch (e: CancellationException) {
        app.downloads.stopped()
        throw e
    }

    private suspend fun loadMissing(): Result {
        // There is nothing to move any more. This one may run in any network, so it must not load.
        if (MOVE in tags) {
            app.downloads.moved()
            return Result.success()
        }
        // `Downloads.resume` starts it again.
        if (app.offlineMode) return Result.success()
        // Each one once: what failed is tried again another time.
        val done = mutableSetOf<String>()
        while (true) {
            // Chosen meanwhile.
            if (files.hasToMove()) return move()
            val missing = files.missing()
            val next = missing.firstOrNull { done.add(it.youtubeId) } ?: break
            app.downloads.report(DownloadStatus.SYNCING)
            show(files.readWanted().size - missing.size, files.readWanted().size)
            try {
                load(next)
                app.downloads.saved(next.youtubeId)
            } catch (_: ApiException) {
                // The server does not have it.
            } catch (e: IOException) {
                if (isFull(e)) {
                    app.downloads.report(DownloadStatus.FULL)
                    return Result.failure()
                }
                files.rescan()
                if (!files.reachable) {
                    app.downloads.report(DownloadStatus.UNREACHABLE)
                    return Result.success()
                }
                if (app.offlineMode) return Result.success()
                if (!app.api.isReachable()) {
                    app.downloads.report(DownloadStatus.PAUSED)
                    return Result.retry()
                }
            }
        }
        app.downloads.report(DownloadStatus.IDLE)
        return Result.success()
    }

    private suspend fun move(): Result {
        app.downloads.report(DownloadStatus.MOVING)
        show(0, 0)
        return try {
            withContext(Dispatchers.IO) {
                files.move({ !isStopped }) { left ->
                    if (left is FolderPlace && files.placeIds().none { it != AppPlace.ID && FolderPlace(app, it).picked == left.picked }) {
                        FolderPlace.release(app, left.picked)
                    }
                }
            }
            app.downloads.moved()
            Result.success()
        } catch (_: IOException) {
            app.downloads.report(DownloadStatus.FULL)
            Result.failure()
        }
    }

    private suspend fun load(track: Download) {
        if (!files.has(track.youtubeId)) {
            fetch(MediaPath.stream(track.id, track.youtubeId)) { write ->
                files.saveAudio(track.youtubeId, write)
            }
        }
        val coverId = track.coverId ?: return
        for (size in files.missingCovers(track)) {
            try {
                fetch(MediaPath.cover(coverId, size)) { write ->
                    files.saveCover(coverId, size, write)
                }
            } catch (e: IOException) {
                // Covers are optional, unless there is no room for them.
                if (isFull(e)) throw e
            }
        }
    }

    private suspend fun fetch(path: String, save: ((OutputStream) -> Unit) -> Unit) {
        app.api.client.newCall(Request.Builder().url(app.api.url(path)).build()).await { response ->
            if (!response.isSuccessful) throw ApiException(response.code, "http_error")
            save { response.body.byteStream().copyTo(it) }
        }
    }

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
