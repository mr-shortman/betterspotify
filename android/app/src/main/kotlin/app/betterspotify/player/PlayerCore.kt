package app.betterspotify.player

import android.annotation.SuppressLint
import android.content.Context
import android.net.Uri
import android.os.PowerManager
import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.core.net.toUri
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import app.betterspotify.net.Api
import app.betterspotify.offline.OfflineFiles
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.math.min
import kotlin.math.pow
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Everything the page wants at once, so that the player changes only once. */
data class Wanted(
    /** null: the queue is the one the player has. */
    val queue: List<Entry>?,
    val index: Int,
    val playing: Boolean,
    /** null: play on where it is. */
    val positionMs: Long?,
    val repeat: Repeat,
    val volume: Float,
    val normalize: Boolean,
    /** The track began on another device. */
    val takeover: Boolean,
)

/**
 * The player of the app. It has the whole queue and needs neither the page nor the server's session to go on: it changes
 * tracks, waits for the network, skips broken tracks (SPEC §5) and counts plays. Main thread only.
 */
@OptIn(UnstableApi::class)
class PlayerCore(
    context: Context,
    private val api: Api,
    private val files: OfflineFiles,
    private val scope: CoroutineScope,
) : MusicPlayer {
    val exo: ExoPlayer = ExoPlayer.Builder(context)
        .setMediaSourceFactory(
            DefaultMediaSourceFactory(
                ResolvingDataSource.Factory(
                    DefaultDataSource.Factory(context, OkHttpDataSource.Factory(api.client)),
                    ::locate,
                ),
            ),
        )
        .setAudioAttributes(
            AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(),
            true,
        )
        .setHandleAudioBecomingNoisy(true)
        .setWakeMode(C.WAKE_MODE_NETWORK)
        .build()

    private val listeners = CopyOnWriteArrayList<(Change) -> Unit>()
    private val counter = PlayCounter(SystemClock::elapsedRealtime)
    private val awake = context.getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "betterspotify:waiting")

    override var entries: List<Entry> = emptyList()
        private set
    override var repeat = Repeat.OFF
        private set
    override var volume = 1f
        private set
    private var normalize = false
    private var waiting = false
    private var errors = 0

    /** Inside a command, whose result is published once at its end. */
    private var busy = false
    private var entered = false
    private var jumped = false
    private var published = PlayerState()
    private var recovery: Job? = null
    private var ticker: Job? = null

    /** The position every [TICK_MS] while there is sound. */
    var onTick: ((PlayerState) -> Unit)? = null

    /** A downloaded file is gone or broken; it plays from the server instead. */
    var onMissing: ((String) -> Unit)? = null

    val entry: Entry? get() = entries.getOrNull(exo.currentMediaItemIndex)

    override val state: PlayerState
        get() {
            val entry = entry ?: return PlayerState()
            return PlayerState(
                index = exo.currentMediaItemIndex,
                trackId = entry.id,
                playing = exo.playWhenReady && exo.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE,
                positionMs = exo.currentPosition,
                durationMs = exo.duration.takeIf { it != C.TIME_UNSET && it > 0 } ?: entry.durationMs,
                waiting = waiting,
            )
        }

    init {
        exo.addListener(Events())
    }

    override fun addListener(listener: (Change) -> Unit) {
        listeners.add(listener)
    }

    override fun removeListener(listener: (Change) -> Unit) {
        listeners.remove(listener)
    }

    // --- commands ------------------------------------------------------------------------------------

    fun show(wanted: Wanted) = command(Cause.PAGE) {
        volume = wanted.volume
        normalize = wanted.normalize
        applyRepeat(wanted.repeat)
        val queue = wanted.queue
        if (queue != null) {
            replaceQueue(queue, wanted.index, wanted.positionMs)
        } else if (wanted.index != exo.currentMediaItemIndex && wanted.index in entries.indices) {
            enter(wanted.index, wanted.positionMs ?: 0)
        } else if (wanted.positionMs != null) {
            moveTo(wanted.positionMs)
        }
        if (wanted.takeover) entry?.let { counter.takeOver(it.id, it.durationMs, wanted.positionMs ?: exo.currentPosition) }
        applyVolume()
        if (wanted.playing) start() else stop()
    }

    override fun setQueue(entries: List<Entry>, index: Int, positionMs: Long?, cause: Cause) = command(cause) {
        replaceQueue(entries, index, positionMs)
        applyVolume()
    }

    override fun setRepeat(repeat: Repeat) = applyRepeat(repeat)

    override fun setVolume(volume: Float) {
        this.volume = volume
        applyVolume()
    }

    override fun jump(index: Int, positionMs: Long, cause: Cause) = command(cause) {
        if (index in entries.indices) enter(index, positionMs)
    }

    override fun seek(positionMs: Long, cause: Cause) = command(cause) { moveTo(positionMs) }

    override fun play(cause: Cause) = command(cause) { start() }

    override fun pause(cause: Cause) = command(cause) { stop() }

    fun next() = command(Cause.USER) { step(::isPlayable) }

    fun previous() = command(Cause.USER) {
        val now = state
        val step = QueueRules.previous(now.index, now.positionMs, now.playing) ?: return@command
        if (step.index == now.index) moveTo(0) else enter(step.index, 0)
    }

    /** Another device plays, or nobody is logged in: no queue, no notification. */
    fun clear() = command(Cause.PAGE) {
        stop()
        entries = emptyList()
        exo.stop()
        exo.clearMediaItems()
        counter.start(null, 0)
    }

    private inline fun command(cause: Cause, failed: Boolean = false, block: () -> Unit) {
        // A command from a listener belongs to the one that runs.
        if (busy) return block()
        busy = true
        try {
            block()
        } finally {
            busy = false
        }
        publish(cause, failed)
    }

    private fun publish(cause: Cause, failed: Boolean = false) {
        val now = state
        val change = Change(cause, now, entered, jumped, failed)
        entered = false
        jumped = false
        val before = published
        published = now
        val same = now.index == before.index && now.trackId == before.trackId && now.playing == before.playing &&
            now.waiting == before.waiting
        if (same && !change.entered && !change.jumped && !failed && cause != Cause.PAGE) return
        for (listener in listeners) listener(change)
    }

    // --- parts of commands ---------------------------------------------------------------------------

    private fun replaceQueue(next: List<Entry>, index: Int, positionMs: Long?) {
        val target = next.getOrNull(index)
        if (target == null) {
            entries = emptyList()
            exo.clearMediaItems()
            counter.start(null, 0)
            return
        }
        val at = exo.currentMediaItemIndex
        if (entry?.id == target.id) {
            // Leave the current item alone, so that the music does not stop.
            val before = next.subList(0, index)
            val after = next.subList(index + 1, next.size)
            if (entries.subList(at + 1, entries.size) != after) {
                exo.removeMediaItems(at + 1, exo.mediaItemCount)
                exo.addMediaItems(after.map(::mediaItem))
            }
            if (entries.subList(0, at) != before) {
                exo.removeMediaItems(0, at)
                exo.addMediaItems(0, before.map(::mediaItem))
            }
            entries = next
            if (positionMs != null) moveTo(positionMs)
            return
        }
        entries = next
        exo.setMediaItems(next.map(::mediaItem), index, positionMs ?: 0)
        begin()
    }

    private fun enter(index: Int, positionMs: Long) {
        val again = index == exo.currentMediaItemIndex
        exo.seekTo(index, positionMs)
        if (again) jumped = true
        begin()
    }

    /** Another entry is the current one. */
    private fun begin() {
        entered = true
        endWaiting()
        applyVolume()
        entry.let { counter.start(it?.id, it?.durationMs ?: 0) }
        if (exo.playWhenReady) exo.prepare()
    }

    private fun moveTo(positionMs: Long) {
        val entry = entry ?: return
        if (positionMs == 0L && exo.currentPosition > RESTART_MS) counter.start(entry.id, entry.durationMs)
        exo.seekTo(positionMs)
        jumped = true
    }

    private fun start() {
        if (entries.isEmpty()) return
        if (exo.playbackState == Player.STATE_IDLE && !waiting) exo.prepare()
        exo.play()
    }

    private fun stop() {
        endWaiting()
        exo.pause()
    }

    private fun step(playable: (Int) -> Boolean) {
        val now = state
        val step = QueueRules.next(entries.size, now.index, now.playing, repeat, playable) ?: return
        enter(step.index, step.positionMs)
        if (!step.playing) stop()
    }

    private fun applyRepeat(repeat: Repeat) {
        this.repeat = repeat
        exo.repeatMode = when (repeat) {
            Repeat.OFF -> Player.REPEAT_MODE_OFF
            Repeat.ALL -> Player.REPEAT_MODE_ALL
            Repeat.ONE -> Player.REPEAT_MODE_ONE
        }
    }

    /** Louder tracks are turned down, quieter ones are not boosted (SPEC §5). */
    private fun applyVolume() {
        val gain = if (normalize) min(entry?.gainDb ?: 0.0, 0.0) else 0.0
        exo.volume = (volume * 10.0.pow(gain / 20)).toFloat().coerceIn(0f, 1f)
    }

    private fun isPlayable(index: Int): Boolean = entries[index].ready

    // --- sources ---------------------------------------------------------------------------------------

    private fun mediaItem(entry: Entry): MediaItem = MediaItem.Builder()
        .setMediaId(entry.id.toString())
        .setUri("$SCHEME://track/${entry.id}?v=${Uri.encode(entry.youtubeId)}")
        .setMediaMetadata(
            MediaMetadata.Builder()
                .setTitle(entry.title)
                .setArtist(entry.artist)
                .setAlbumTitle(entry.album)
                .setDurationMs(entry.durationMs.takeIf { it > 0 })
                .setArtworkUri(if (entry.hasCover) "$SCHEME://cover/${Uri.encode(entry.youtubeId)}".toUri() else null)
                .build(),
        )
        .build()

    /** The downloaded file, otherwise the server. Called when a track is loaded, on a loader thread. */
    private fun locate(spec: DataSpec): DataSpec {
        if (spec.uri.scheme != SCHEME) return spec
        val youtubeId = spec.uri.getQueryParameter("v").orEmpty()
        files.audio(youtubeId)?.let { return spec.withUri(Uri.fromFile(it)) }
        val id = spec.uri.lastPathSegment
        return spec.withUri(api.url("/api/tracks/$id/stream?v=${Uri.encode(youtubeId)}").toUri())
    }

    // --- what happens by itself ------------------------------------------------------------------------

    private inner class Events : Player.Listener {
        override fun onMediaItemTransition(item: MediaItem?, reason: Int) {
            if (busy) return
            if (reason != Player.MEDIA_ITEM_TRANSITION_REASON_AUTO && reason != Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT) return
            command(Cause.AUTO) {
                if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT) jumped = true
                begin()
            }
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            if (busy || playbackState != Player.STATE_ENDED || entries.isEmpty()) return
            command(Cause.AUTO) {
                exo.pause()
                // The next "play" starts over.
                exo.seekTo(exo.currentMediaItemIndex, 0)
                jumped = true
                entry?.let { counter.start(it.id, it.durationMs) }
            }
        }

        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) = outside()

        override fun onPlaybackSuppressionReasonChanged(playbackSuppressionReason: Int) = outside()

        private fun outside() {
            if (!busy) publish(Cause.USER)
        }

        override fun onIsPlayingChanged(isPlaying: Boolean) {
            counter.sound(isPlaying)
            count()
            ticker?.cancel()
            if (!isPlaying) return
            errors = 0
            ticker = scope.launch {
                while (true) {
                    delay(TICK_MS)
                    count()
                    onTick?.invoke(state)
                }
            }
        }

        override fun onPlayerError(error: PlaybackException) {
            recovery?.cancel()
            recovery = scope.launch { recover(error) }
        }
    }

    private fun count() {
        val play = counter.check() ?: return
        scope.launch {
            val body = buildJsonObject {
                put("track_id", play.trackId)
                put("played_ms", play.playedMs)
            }
            try {
                api.send("POST", "/api/history", body)
            } catch (_: IOException) {
                // Plays without a connection are not counted (SPEC §5.1).
            }
        }
    }

    /** The current track could not be loaded (SPEC §5 "Connection loss"). The player is idle at its position. */
    private suspend fun recover(error: PlaybackException) {
        val broken = entry ?: return
        if (error.errorCode in FILE_ERRORS && files.has(broken.youtubeId)) {
            files.delete(broken.youtubeId)
            onMissing?.invoke(broken.youtubeId)
            exo.prepare()
            return
        }
        // Paused: the next "play" tries again.
        if (!exo.playWhenReady) return
        val reachable = api.isReachable()
        if (entry?.id != broken.id || !exo.playWhenReady) return
        if (reachable) {
            errors += 1
            if (errors >= MAX_ERRORS) {
                errors = 0
                command(Cause.AUTO, failed = true) { stop() }
            } else {
                command(Cause.AUTO) { step(::isPlayable) }
            }
            return
        }
        val now = exo.currentMediaItemIndex
        val next = QueueRules.nextAvailable(entries.size, now, repeat) { files.has(entries[it].youtubeId) }
        if (next != null && files.has(entries[next].youtubeId)) {
            command(Cause.AUTO) { enter(next, 0) }
            return
        }
        waitForNetwork()
    }

    @SuppressLint("WakelockTimeout")
    private suspend fun waitForNetwork() {
        waiting = true
        // Without the player's own lock the device would sleep and never notice that the network is back.
        awake.acquire(MAX_WAIT_MS)
        publish(Cause.AUTO)
        while (waiting) {
            delay(RETRY_MS)
            if (waiting && api.isReachable()) {
                endWaiting()
                exo.prepare()
                publish(Cause.AUTO)
            }
        }
    }

    private fun endWaiting() {
        waiting = false
        if (awake.isHeld) awake.release()
    }

    companion object {
        const val SCHEME = "betterspotify"
        private const val TICK_MS = 500L
        private const val RESTART_MS = 2000L
        private const val RETRY_MS = 5000L
        private const val MAX_WAIT_MS = 600_000L
        private const val MAX_ERRORS = 3

        private val FILE_ERRORS = setOf(
            PlaybackException.ERROR_CODE_IO_UNSPECIFIED,
            PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND,
            PlaybackException.ERROR_CODE_IO_NO_PERMISSION,
            PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE,
            PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED,
            PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED,
        )
    }
}
