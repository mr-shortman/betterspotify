package app.homejam.player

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
import app.homejam.R
import app.homejam.net.Api
import app.homejam.net.MediaPath
import app.homejam.net.Repeat
import app.homejam.offline.OfflineFiles
import java.io.FileNotFoundException
import kotlin.math.min
import kotlin.math.pow
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Everything the player should do, at once, so that it changes only once. */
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
    val takeover: Boolean = false,
    /** The server counts the plays of a party, and every speaker starts at the same moment. */
    val party: Boolean = false,
)

/**
 * The player of the app: Media3 with the whole queue, so that one track goes into the next without a gap. It is told what to
 * play ([show]) and tells what happens by itself ([events]). Main thread only.
 *
 * For a crossfade there are two ExoPlayers. [exo] is the one everybody sees; shortly before the end of a track [spare] gets
 * the same queue at the next track, and when the fade begins the two change places. The old one plays its track to the end.
 */
@OptIn(UnstableApi::class)
class PlayerCore(
    private val context: Context,
    private val api: Api,
    private val files: OfflineFiles,
    private val streams: StreamCache,
    private val scope: CoroutineScope,
    private val offlineMode: () -> Boolean,
    /** Asks the server whether it is there. */
    private val isReachable: suspend () -> Boolean,
) {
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
                    DefaultDataSource.Factory(context, streams.over(OkHttpDataSource.Factory(api.client))),
                    ::locate,
                ),
            ),
        )
        .setPlaybackLooper(playback.looper)
        .setWakeMode(C.WAKE_MODE_NETWORK)
        .build()

    private val counter = PlayCounter(SystemClock::elapsedRealtime)
    private val awake = context.getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "homejam:waiting")

    var entries: List<Entry> = emptyList()
        private set
    private var repeat = Repeat.OFF
    private var volume = 1f
    private var crossfadeMs = 0L
    private var normalize = false
    private var party = false

    /** The track [spare] is ready for, with the queue it has. */
    private var prepared: Prepared? = null
    private var fade: Fade? = null

    /** The song whose copy in [streams] was given up last. */
    private var loadedAgain: String? = null
    private val useAac = mutableSetOf<String>()
    var waiting = false
        private set
    private var errors = 0

    /** Inside a command: what the players say then is no news. */
    private var busy = false
    private var recovery: Job? = null
    private var ticker: Job? = null
    private var watcher: Job? = null

    /** [exo] is another player now. */
    var onSwap: (() -> Unit)? = null

    /** Something the notification shows is different. */
    val listeners = mutableListOf<() -> Unit>()

    /** Set once, before anything plays. */
    lateinit var events: PlayerEvents

    val index: Int get() = exo.currentMediaItemIndex
    val entry: Entry? get() = entries.getOrNull(index)
    val positionMs: Long get() = exo.currentPosition
    val durationMs: Long get() = exo.duration.takeIf { it != C.TIME_UNSET && it > 0 } ?: entry?.durationMs ?: 0

    /** What the user sees: also true while the player loads or waits for the network. */
    val playing: Boolean
        get() = entries.isNotEmpty() && exo.playWhenReady &&
            exo.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE

    /** There is sound right now. */
    val sounding: Boolean get() = exo.isPlaying
    val fading: Boolean get() = fade != null

    /** Loading ended with an error. */
    val stuck: Boolean get() = exo.playbackState == Player.STATE_IDLE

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

    // --- commands ------------------------------------------------------------------------------------

    fun show(wanted: Wanted) = command {
        volume = wanted.volume
        normalize = wanted.normalize
        crossfadeMs = wanted.crossfadeMs
        if (party && !wanted.party) setSpeed(1f)
        // The same song can be playing when joining or leaving a party. Its stream format changes.
        val formatChanged = party != wanted.party && entries.any { it.flac }
        party = wanted.party
        applyRepeat(wanted.repeat)
        val queue = wanted.queue ?: entries.takeIf { formatChanged }
        if (queue != null) {
            if (formatChanged) unprepare()
            replaceQueue(queue, wanted.index, wanted.positionMs, formatChanged)
        } else if (wanted.index != index && wanted.index in entries.indices) {
            enter(wanted.index, wanted.positionMs ?: 0)
        } else if (wanted.positionMs != null) {
            moveTo(wanted.positionMs)
        }
        if (wanted.takeover) entry?.let { counter.takeOver(it.id, it.durationMs, wanted.positionMs ?: positionMs) }
        applyVolume()
        // During a call it is silent already, and pausing would keep it from going on afterwards.
        if (wanted.playing) start() else if (playing) stop()
    }

    /** A little faster or slower, for the speakers of a party. */
    fun setSpeed(speed: Float) {
        if (exo.playbackParameters.speed != speed) exo.setPlaybackSpeed(speed)
    }

    /** Another device plays, or nobody is logged in: no queue, no notification. */
    fun clear() = command {
        stop()
        unprepare()
        setSpeed(1f)
        entries = emptyList()
        exo.stop()
        exo.clearMediaItems()
        useAac.clear()
        counter.start(null, 0)
    }

    private inline fun command(block: () -> Unit) {
        // A command from a listener belongs to the one that runs.
        if (busy) return block()
        busy = true
        try {
            block()
        } finally {
            busy = false
        }
        changed()
    }

    private fun changed() {
        for (listener in listeners.toList()) listener()
    }

    // --- parts of commands ---------------------------------------------------------------------------

    private fun replaceQueue(next: List<Entry>, index: Int, positionMs: Long?, formatChanged: Boolean) {
        val target = next.getOrNull(index)
        if (target == null) {
            endFade()
            entries = emptyList()
            exo.clearMediaItems()
            counter.start(null, 0)
            return
        }
        val at = exo.currentMediaItemIndex
        if (entry?.id == target.id && !formatChanged) {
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
        val resume = positionMs ?: if (entry?.id == target.id) this.positionMs else 0
        entries = next
        exo.setMediaItems(next.map(::mediaItem), index, resume)
        begin()
    }

    private fun enter(index: Int, positionMs: Long) {
        exo.seekTo(index, positionMs)
        begin()
    }

    /** Another entry is the current one. */
    private fun begin() {
        endFade()
        endWaiting()
        applyVolume()
        entry.let { counter.start(it?.id, it?.durationMs ?: 0) }
        // The speakers of a party start together, so the track has to be there before.
        if (exo.playWhenReady || party) exo.prepare()
    }

    private fun moveTo(positionMs: Long) {
        val entry = entry ?: return
        if (positionMs == 0L && exo.currentPosition > RESTART_MS) counter.start(entry.id, entry.durationMs)
        exo.seekTo(positionMs)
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
        command {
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
            if (!playing) endFade()
            onSwap?.invoke()
        }
        events.onEnded()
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
        .setUri(
            "$SCHEME://track/${entry.id}?v=${Uri.encode(entry.youtubeId)}" +
                if (entry.flac && !party && entry.youtubeId !in useAac) "&flac=1" else "",
        )
        .setMediaMetadata(
            MediaMetadata.Builder()
                .setTitle(entry.title)
                .setArtist(entry.artist)
                .setAlbumTitle(entry.album)
                .setDurationMs(entry.durationMs.takeIf { it > 0 })
                .setArtworkUri(entry.coverId?.let { "$SCHEME://cover/${Uri.encode(it)}".toUri() })
                .build(),
        )
        .build()

    /** The downloaded file, otherwise the server. Called when a track is loaded, on a loader thread. */
    private fun locate(spec: DataSpec): DataSpec {
        if (spec.uri.scheme != SCHEME) return spec
        val youtubeId = spec.uri.getQueryParameter("v").orEmpty()
        if (youtubeId == TICK) return spec.withUri("android.resource://${context.packageName}/${R.raw.tick}".toUri())
        files.audio(youtubeId)?.let { return spec.withUri(it.toUri()) }
        // ExoPlayer does not try again after this one.
        if (offlineMode()) throw FileNotFoundException("Not downloaded: $youtubeId")
        val id = spec.uri.lastPathSegment?.toLongOrNull() ?: throw FileNotFoundException("No track")
        val flac = spec.uri.getQueryParameter("flac") == "1"
        return spec.withUri(api.url(MediaPath.stream(id, youtubeId, flac)).toUri())
    }

    // --- what happens by itself ------------------------------------------------------------------------

    /** Only what happens to [exo] counts, the other player finishes its track unheard of. */
    private inner class Events(private val player: ExoPlayer) : Player.Listener {
        override fun onMediaItemTransition(item: MediaItem?, reason: Int) {
            if (busy || player !== exo) return
            if (reason != Player.MEDIA_ITEM_TRANSITION_REASON_AUTO && reason != Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT) return
            command { begin() }
            events.onEnded()
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            if (busy || player !== exo || playbackState != Player.STATE_ENDED || entries.isEmpty()) return
            command {
                exo.pause()
                // The next "play" starts over.
                exo.seekTo(index, 0)
                entry?.let { counter.start(it.id, it.durationMs) }
            }
            events.onEnded()
        }

        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) = outside()

        override fun onPlaybackSuppressionReasonChanged(playbackSuppressionReason: Int) = outside()

        /** Buttons are commands, so this is the system: another app wants the sound, or gives it back. */
        private fun outside() {
            if (busy || player !== exo) return
            if (!playing) endFade()
            changed()
            events.onInterruption(if (exo.playWhenReady) Interruption.SHORT else Interruption.LOST, playing)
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
                    events.onPosition(positionMs, durationMs)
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
        if (!party) events.onPlay(play)
    }

    /** The current track could not be loaded. The player is idle at its position. */
    private suspend fun recover(error: PlaybackException) {
        val broken = entry ?: return
        if (error.errorCode in FILE_ERRORS && files.has(broken.youtubeId)) {
            files.delete(broken.youtubeId)
            events.onMissing(broken.youtubeId)
            exo.prepare()
            return
        }
        // Some platform decoders cannot play high resolution or multichannel FLAC. Retry only once.
        val canUseAac = broken.flac && !party && !files.has(broken.youtubeId) && broken.youtubeId !in useAac
        val fallBack = canUseAac && isFlacToBlame(error.errorCode, isReachable)
        if (entry?.id != broken.id) return
        if (fallBack) {
            useAac.add(broken.youtubeId)
            val resume = positionMs
            command {
                unprepare()
                exo.setMediaItems(entries.map(::mediaItem), index, resume)
                exo.prepare()
            }
            return
        }
        // A broken copy would fail every time. Only once: the file on the server may be the broken one.
        if (error.errorCode in FORMAT_ERRORS && broken.youtubeId != loadedAgain) {
            loadedAgain = broken.youtubeId
            val copied = withContext(Dispatchers.IO) { streams.remove(broken.youtubeId) }
            if (entry?.id != broken.id) return
            if (copied) {
                exo.prepare()
                return
            }
        }
        // Paused: the next "play" tries again.
        if (!exo.playWhenReady) return
        val reachable = isReachable()
        if (entry?.id != broken.id || !exo.playWhenReady) return
        if (reachable) {
            errors += 1
            if (errors >= MAX_ERRORS) {
                errors = 0
                events.onFailed()
            } else {
                events.onBroken()
            }
        } else if (!events.onUnreachable()) {
            waitForNetwork()
        }
    }

    /** The offline mode begins: there is no network to wait for. What is loaded already plays to its end. */
    fun connectionForbidden() {
        if (waiting) recovery = scope.launch { if (!events.onUnreachable()) command { stop() } }
    }

    @SuppressLint("WakelockTimeout")
    private suspend fun waitForNetwork() {
        waiting = true
        // Without the player's own lock the device would sleep and never notice that the network is back.
        awake.acquire(MAX_WAIT_MS)
        events.onWaiting(true)
        changed()
        while (waiting) {
            delay(RETRY_MS)
            if (waiting && isReachable()) {
                endWaiting()
                exo.prepare()
                changed()
            }
        }
    }

    private fun endWaiting() {
        if (waiting) {
            waiting = false
            events.onWaiting(false)
        }
        if (awake.isHeld) awake.release()
    }

    companion object {
        const val SCHEME = "homejam"

        /** Instead of the id of an audio: the ticks for matching the speakers of a party by ear (`scripts/tick.sh`). */
        const val TICK = "tick"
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

        /** The content is wrong, not the way to it. */
        private val FORMAT_ERRORS = setOf(
            PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE,
            PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED,
            PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED,
        )

        private val FILE_ERRORS = FORMAT_ERRORS + setOf(
            PlaybackException.ERROR_CODE_IO_UNSPECIFIED,
            PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND,
            PlaybackException.ERROR_CODE_IO_NO_PERMISSION,
        )
    }
}
