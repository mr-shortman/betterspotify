package app.betterspotify.player

import android.annotation.SuppressLint
import android.content.Context
import android.net.Uri
import android.os.HandlerThread
import android.os.PowerManager
import android.os.Process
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
import java.io.FileNotFoundException
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.math.min
import kotlin.math.pow
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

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
    val crossfadeMs: Long,
    /** The track began on another device. */
    val takeover: Boolean,
    /** The server counts the plays of a party. */
    val party: Boolean = false,
)

/**
 * The player of the app. It has the whole queue and needs neither the page nor the server's session to go on: it changes
 * tracks, waits for the network, skips broken tracks and counts plays. Main thread only.
 *
 * For a crossfade there are two ExoPlayers. [exo] is the one everybody sees; shortly before the end of a track [spare] gets
 * the same queue at the next track, and when the fade begins the two change places. The old one plays its track to the end.
 */
@OptIn(UnstableApi::class)
class PlayerCore(
    private val context: Context,
    private val api: Api,
    private val files: OfflineFiles,
    private val plays: PlayOutbox,
    private val scope: CoroutineScope,
    private val offlineMode: () -> Boolean,
) : MusicPlayer {
    /** One thread for both: they hand the audio focus over there, and that only works in a fixed order. */
    private val playback = HandlerThread("playback", Process.THREAD_PRIORITY_AUDIO).apply { start() }

    var exo: ExoPlayer = createPlayer()
        private set
    private var spare: ExoPlayer = createPlayer()

    /** Both, in a fixed order. */
    val players: List<ExoPlayer> = listOf(exo, spare)

    private fun createPlayer(): ExoPlayer = ExoPlayer.Builder(context)
        .setMediaSourceFactory(
            DefaultMediaSourceFactory(
                ResolvingDataSource.Factory(
                    DefaultDataSource.Factory(context, OkHttpDataSource.Factory(api.client)),
                    ::locate,
                ),
            ),
        )
        .setPlaybackLooper(playback.looper)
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
    override var crossfadeMs = 0L
        private set
    private var normalize = false
    private var party = false

    /** The track [spare] is ready for, with the queue it has. */
    private var prepared: Prepared? = null
    private var fade: Fade? = null
    private var waiting = false
    private var errors = 0

    /** Inside a command, whose result is published once at its end. */
    private var busy = false
    private var entered = false
    private var jumped = false
    private var published = PlayerState()
    private var recovery: Job? = null
    private var ticker: Job? = null
    private var watcher: Job? = null

    /** [exo] is another player now. */
    var onSwap: (() -> Unit)? = null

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
        for (player in players) player.addListener(Events(player))
        listenToSystem(exo, true)
        listenToSystem(spare, false)
    }

    /** Audio focus and unplugged headphones concern only [exo]; two players would take the focus from each other. */
    private fun listenToSystem(player: ExoPlayer, on: Boolean) {
        player.setAudioAttributes(MUSIC, on)
        player.setHandleAudioBecomingNoisy(on)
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
        crossfadeMs = wanted.crossfadeMs
        party = wanted.party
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

    override fun setCrossfade(crossfadeMs: Long) {
        this.crossfadeMs = crossfadeMs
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
        unprepare()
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

    private fun publish(cause: Cause, failed: Boolean = false, interruption: Interruption? = null) {
        val now = state
        val change = Change(cause, now, entered, jumped, failed, interruption)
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
            endFade()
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
        endFade()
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
        endFade()
    }

    private fun step(playable: (Int) -> Boolean) {
        val now = state
        val step = QueueRules.next(entries.size, now.index, now.playing, repeat, playable) ?: return
        enter(step.index, step.positionMs)
        if (!step.playing) stop()
    }

    private fun applyRepeat(repeat: Repeat) {
        this.repeat = repeat
        val mode = when (repeat) {
            Repeat.OFF -> Player.REPEAT_MODE_OFF
            Repeat.ALL -> Player.REPEAT_MODE_ALL
            Repeat.ONE -> Player.REPEAT_MODE_ONE
        }
        for (player in players) player.repeatMode = mode
    }

    /** Louder tracks are turned down, quieter ones are not boosted. */
    private fun applyVolume() {
        val fade = fade
        val gains = fade?.let { Crossfade.gains((SystemClock.elapsedRealtime() - it.startedAt).toDouble() / it.ms) }
        exo.volume = volumeOf(entry, gains?.incoming ?: 1.0)
        if (fade != null && gains != null) spare.volume = volumeOf(fade.outgoing, gains.outgoing)
    }

    private fun volumeOf(entry: Entry?, factor: Double): Float {
        val gain = if (normalize) min(entry?.gainDb ?: 0.0, 0.0) else 0.0
        return (volume * 10.0.pow(gain / 20) * factor).toFloat().coerceIn(0f, 1f)
    }

    private fun isPlayable(index: Int): Boolean = entries[index].ready

    // --- crossfade -------------------------------------------------------------------------------------

    private class Prepared(val entries: List<Entry>, val index: Int)

    private class Fade(val ms: Long, val startedAt: Long, val outgoing: Entry, val steps: Job)

    /** Runs while there is sound: gets [spare] ready before the end of the track and begins the fade in time. */
    private suspend fun watchForEnd() {
        while (true) {
            val next = exo.nextMediaItemIndex
            val length = if (fade == null) fadeLength(next) else 0
            val untilFade = exo.duration - exo.currentPosition - length
            if (length > 0 && untilFade <= PREPARE_AHEAD_MS) prepare(next)
            if (length > 0 && untilFade <= 0) crossfade(next, length + untilFade)
            delay(if (length > 0) untilFade.coerceIn(FADE_STEP_MS, TICK_MS) else TICK_MS)
        }
    }

    /** 0: the track just plays to its end. */
    private fun fadeLength(next: Int): Long {
        val entry = entry ?: return 0
        val following = entries.getOrNull(next) ?: return 0
        if (repeat == Repeat.ONE || !following.ready || following.id == entry.id || exo.duration == C.TIME_UNSET) return 0
        return Crossfade.length(crossfadeMs, exo.duration, following.durationMs)
    }

    private fun prepare(index: Int) {
        val done = prepared
        if (done != null && done.entries === entries && done.index == index) return
        prepared = Prepared(entries, index)
        spare.setMediaItems(entries.map(::mediaItem), index, 0)
        spare.prepare()
    }

    private fun unprepare() {
        if (prepared == null) return
        prepared = null
        spare.stop()
        spare.clearMediaItems()
    }

    /** Not loaded yet: the next round tries again with what is left. */
    private fun crossfade(next: Int, ms: Long) {
        val outgoing = entry ?: return
        if (ms < MIN_FADE_MS || spare.playbackState != Player.STATE_READY) return
        command(Cause.AUTO) {
            val before = exo
            exo = spare
            spare = before
            prepared = null
            begin()
            // In this order, otherwise the old player loses the focus to the new one and pauses.
            listenToSystem(spare, false)
            listenToSystem(exo, true)
            val steps = scope.launch {
                delay(FADE_STEP_MS)
                while (SystemClock.elapsedRealtime() - (fade ?: return@launch).startedAt < ms) {
                    applyVolume()
                    delay(FADE_STEP_MS)
                }
                endFade()
            }
            fade = Fade(ms, SystemClock.elapsedRealtime(), outgoing, steps)
            applyVolume()
            exo.play()
            // Another app has the sound and does not give it away, for example a call.
            if (!state.playing) endFade()
            onSwap?.invoke()
        }
    }

    /** The outgoing track falls silent. */
    private fun endFade() {
        val ending = fade ?: return
        fade = null
        ending.steps.cancel()
        spare.pause()
        spare.stop()
        spare.clearMediaItems()
        applyVolume()
    }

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
        // ExoPlayer does not try again after this one.
        if (offlineMode()) throw FileNotFoundException("Not downloaded: $youtubeId")
        val id = spec.uri.lastPathSegment
        return spec.withUri(api.url("/api/tracks/$id/stream?v=${Uri.encode(youtubeId)}").toUri())
    }

    // --- what happens by itself ------------------------------------------------------------------------

    /** Only what happens to [exo] counts, the other player finishes its track unheard of. */
    private inner class Events(private val player: ExoPlayer) : Player.Listener {
        override fun onMediaItemTransition(item: MediaItem?, reason: Int) {
            if (busy || player !== exo) return
            if (reason != Player.MEDIA_ITEM_TRANSITION_REASON_AUTO && reason != Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT) return
            command(Cause.AUTO) {
                if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT) jumped = true
                begin()
            }
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            if (busy || player !== exo || playbackState != Player.STATE_ENDED || entries.isEmpty()) return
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

        /** Buttons are commands, so this is the system: another app wants the sound, or gives it back. */
        private fun outside() {
            if (busy || player !== exo) return
            if (!state.playing) endFade()
            publish(Cause.USER, interruption = if (exo.playWhenReady) Interruption.SHORT else Interruption.LOST)
        }

        override fun onIsPlayingChanged(isPlaying: Boolean) {
            if (player !== exo) return
            counter.sound(isPlaying)
            count()
            ticker?.cancel()
            watcher?.cancel()
            if (!isPlaying) return
            errors = 0
            ticker = scope.launch {
                while (true) {
                    delay(TICK_MS)
                    count()
                    onTick?.invoke(state)
                }
            }
            watcher = scope.launch { watchForEnd() }
        }

        override fun onPlayerError(error: PlaybackException) {
            // The next track could not be loaded ahead: it gets its chance when the current one is over.
            if (player !== exo) return
            recovery?.cancel()
            recovery = scope.launch { recover(error) }
        }
    }

    private fun count() {
        val play = counter.check() ?: return
        if (party) return
        scope.launch { plays.send(play) }
    }

    /** The current track could not be loaded. The player is idle at its position. */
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
        if (offlineMode()) command(Cause.AUTO) { stop() } else waitForNetwork()
    }

    /** The offline mode begins: there is no network to wait for. What is loaded already plays to its end. */
    fun connectionForbidden() {
        if (waiting) command(Cause.AUTO) { stop() }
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
        private const val FADE_STEP_MS = 50L

        /** With less than this left, for example after a seek, the track simply ends. */
        private const val MIN_FADE_MS = 300L
        private const val PREPARE_AHEAD_MS = 15_000L
        private const val RESTART_MS = 2000L
        private const val RETRY_MS = 5000L
        private const val MAX_WAIT_MS = 600_000L
        private const val MAX_ERRORS = 3

        private val MUSIC: AudioAttributes =
            AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build()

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
