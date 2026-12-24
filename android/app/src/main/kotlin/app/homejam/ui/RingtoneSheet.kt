package app.homejam.ui

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import app.homejam.App
import app.homejam.R
import app.homejam.errorText
import app.homejam.net.Track
import app.homejam.ringtone.Ringtones
import java.io.IOException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Which part of a song rings, to be found by ear, and the permission of the system. */
@SuppressLint("NewApi") // The menu only offers it where `Ringtones.supported` is true.
@Composable
fun RingtoneSheet(track: Track, onClose: () -> Unit) {
    val account = LocalAccount.current
    val context = LocalContext.current
    val app = context.applicationContext as App
    var song by remember { mutableStateOf<Uri?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var startMs by remember { mutableLongStateOf(0L) }
    var length by remember { mutableStateOf<Int?>(LENGTHS[1]) }
    var allowed by remember { mutableStateOf(Ringtones.isAllowed(context)) }
    val preview = remember { Preview(context.getSystemService(AudioManager::class.java)) }
    val latest = maxOf(0L, track.durationMs - SHORTEST_MS)
    val failed = text(R.string.ringtone_failed)
    val refused = text(R.string.ringtone_refused)
    val endMs = length?.let { startMs + it * 1000L }?.takeIf { it < track.durationMs }

    DisposableEffect(Unit) {
        onDispose {
            preview.release()
            Ringtones.forget(app)
        }
    }
    LaunchedEffect(Unit) {
        try {
            song = Ringtones.load(app, track)
        } catch (e: IOException) {
            error = context.errorText(e)
        }
    }
    LaunchedEffect(preview.playing, startMs, endMs) {
        if (preview.playing) preview.loop(startMs, endMs)
    }

    /** The scope of the account: leaving the sheet must not stop it halfway. */
    fun save() {
        val file = song ?: return
        busy = true
        error = null
        preview.stop()
        account.scope.launch {
            try {
                Ringtones.set(app, track, file, startMs, endMs)
                account.say(R.string.ringtone_done, track.title)
                onClose()
            } catch (_: IOException) {
                error = failed
            } finally {
                busy = false
            }
        }
    }
    val settings = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        allowed = Ringtones.isAllowed(context)
        if (allowed) save() else error = refused
    }
    fun start() {
        error = null
        if (allowed) return save()
        preview.stop()
        try {
            settings.launch(Ringtones.permission(context))
        } catch (_: ActivityNotFoundException) {
            error = refused
        }
    }

    Sheet({ if (!busy) onClose() }) {
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 24.dp).padding(bottom = 20.dp),
            Arrangement.spacedBy(14.dp),
        ) {
            Heading(text(R.string.ringtone_title))
            Label("${track.title} · ${track.artist.name}", style = Type.second, role = Role.MUTED, lines = 1)
            val file = song
            if (file == null) {
                if (error == null) {
                    Column(Modifier.fillMaxWidth().padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally) { Spinner() }
                }
            } else {
                val startsAt = text(R.string.ringtone_start, duration(startMs))
                Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                    Label(startsAt, Modifier.weight(1f), Type.title.tabular)
                    IconButton(Icons.Minus, text(R.string.ringtone_earlier), { startMs = maxOf(0L, startMs - 1000) }, ground = Role.RAISED, enabled = startMs > 0)
                    IconButton(Icons.Plus, text(R.string.ringtone_later), { startMs = minOf(latest, startMs + 1000) }, ground = Role.RAISED, enabled = startMs < latest)
                }
                if (latest > 0) {
                    LevelSlider(startMs.toFloat(), { startMs = it.toLong() }, startsAt, Modifier.fillMaxWidth(), 0f..latest.toFloat())
                }
                Label(text(R.string.ringtone_length), style = Type.second, role = Role.MUTED)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (seconds in LENGTHS) Chip(text(R.string.ringtone_seconds, seconds), length == seconds, { length = seconds })
                    Chip(text(R.string.ringtone_to_end), length == null, { length = null })
                }
                QuietButton(
                    text(if (preview.playing) R.string.pause else R.string.ringtone_listen),
                    { if (preview.playing) preview.stop() else preview.play(context, file) },
                    Modifier.fillMaxWidth(), if (preview.playing) Icons.PauseFilled else Icons.PlayFilled, enabled = !busy,
                )
                if (!allowed) Label(text(R.string.ringtone_permission), style = Type.second, role = Role.MUTED)
            }
            error?.let { Label(it, style = Type.second, role = Role.DANGER) }
            MainButton(text(R.string.ringtone_set), ::start, Modifier.fillMaxWidth(), Icons.BellRing, enabled = song != null, busy = busy)
        }
    }
}

private val LENGTHS = listOf(15, 30, 60)
private const val SHORTEST_MS = 5000L

/** Plays the part again and again, as a call would. The music of the app pauses for it and comes back. */
private class Preview(private val audio: AudioManager) {
    var playing by mutableStateOf(false)
        private set
    private var player: MediaPlayer? = null
    private val sound = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build()
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(sound)
        .setOnAudioFocusChangeListener { if (it < 0) stop() }.build()

    fun play(context: Context, song: Uri) {
        try {
            val ready = player ?: MediaPlayer().also {
                player = it
                it.setAudioAttributes(sound)
                it.setDataSource(context, song)
                it.prepare()
            }
            if (audio.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return
            ready.start()
            playing = true
        } catch (_: IOException) {
            release()
        } catch (_: IllegalStateException) {
            release()
        } catch (_: SecurityException) {
            // The folder of the downloads is not ours any more.
            release()
        }
    }

    /** From the start again whenever the times change; ends when it is cancelled. */
    suspend fun loop(startMs: Long, endMs: Long?) {
        // The finger is still on the slider.
        delay(SETTLED_MS)
        while (true) {
            val player = player ?: return
            player.seekTo(startMs, MediaPlayer.SEEK_CLOSEST)
            player.start()
            do delay(STEP_MS) while (player.isPlaying && (endMs == null || player.currentPosition < endMs))
        }
    }

    fun stop() {
        if (!playing) return
        playing = false
        player?.pause()
        audio.abandonAudioFocusRequest(focus)
    }

    fun release() {
        stop()
        player?.release()
        player = null
    }

    private companion object {
        const val SETTLED_MS = 150L
        const val STEP_MS = 50L
    }
}
