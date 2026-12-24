package app.homejam.ringtone

import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.Settings
import androidx.annotation.ChecksSdkIntAtLeast
import androidx.annotation.RequiresApi
import androidx.core.net.toUri
import app.homejam.App
import app.homejam.net.ApiException
import app.homejam.net.MediaPath
import app.homejam.net.Track
import app.homejam.net.await
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.Request

/**
 * A part of a song as the ringtone of the phone. It becomes a file of its own in the folder for ringtones, so it goes on
 * without the server and is also offered in the settings of the system, for example for a single contact.
 */
object Ringtones {
    /** Before Android 10 an app needs access to all files of the user for this. */
    @get:ChecksSdkIntAtLeast(api = Build.VERSION_CODES.Q)
    val supported: Boolean get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

    fun isAllowed(context: Context): Boolean = Settings.System.canWrite(context)

    /** The page of the system where the user allows it. */
    fun permission(context: Context) = Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS, "package:${context.packageName}".toUri())

    private fun folder(app: App) = File(app.cacheDir, "ringtone")

    /** Address of the whole song: the download, which may lie in a folder of the user, otherwise a copy from the server. */
    suspend fun load(app: App, track: Track): Uri = withContext(Dispatchers.IO) {
        app.files.audio(track.youtubeId)?.let { return@withContext it.toUri() }
        val folder = folder(app).apply { mkdirs() }
        val file = File(folder, "song.m4a")
        val request = Request.Builder().url(app.api.url(MediaPath.stream(track.id, track.youtubeId))).build()
        app.api.client.newCall(request).await { response ->
            if (!response.isSuccessful) throw ApiException(response.code, "http_error")
            file.outputStream().use { response.body.byteStream().copyTo(it) }
        }
        file.toUri()
    }

    fun forget(app: App) {
        folder(app).deleteRecursively()
    }

    /** Makes the part between the two times the ringtone; [endMs] is null for the end of the song. */
    @RequiresApi(Build.VERSION_CODES.Q)
    suspend fun set(app: App, track: Track, song: Uri, startMs: Long, endMs: Long?) = withContext(Dispatchers.IO) {
        val part = File(folder(app).apply { mkdirs() }, "part.m4a")
        try {
            cut(app, song, part, startMs, endMs)
            val uri = save(app, track, part)
            RingtoneManager.setActualDefaultRingtoneUri(app, RingtoneManager.TYPE_RINGTONE, uri)
        } catch (e: IllegalStateException) {
            throw IOException(e)
        } catch (e: IllegalArgumentException) {
            throw IOException(e)
        } catch (e: SecurityException) {
            throw IOException(e)
        } finally {
            part.delete()
        }
    }

    /** Copies the packets of the audio, so it is quick and does not sound worse; exact to about 20 ms. */
    @SuppressLint("WrongConstant") // The flags of the extractor and of the codec have the same value for a key frame.
    private fun cut(context: Context, from: Uri, to: File, startMs: Long, endMs: Long?) {
        val extractor = MediaExtractor()
        val muxer = MediaMuxer(to.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        try {
            extractor.setDataSource(context, from, null)
            val audio = (0 until extractor.trackCount).firstOrNull {
                extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
            } ?: throw IOException("No audio")
            extractor.selectTrack(audio)
            val format = extractor.getTrackFormat(audio)
            val output = muxer.addTrack(format)
            muxer.start()
            extractor.seekTo(startMs * 1000, MediaExtractor.SEEK_TO_CLOSEST_SYNC)
            val size = if (format.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) format.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE) else 0
            val buffer = ByteBuffer.allocate(maxOf(size, BUFFER))
            val info = MediaCodec.BufferInfo()
            val first = extractor.sampleTime
            while (true) {
                val count = extractor.readSampleData(buffer, 0)
                val time = extractor.sampleTime
                if (count < 0 || (endMs != null && time >= endMs * 1000)) break
                info.set(0, count, time - first, extractor.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC)
                muxer.writeSampleData(output, buffer, info)
                extractor.advance()
            }
            muxer.stop()
        } finally {
            muxer.release()
            extractor.release()
        }
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun save(app: App, track: Track, part: File): Uri {
        val resolver = app.contentResolver
        val folder = MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        val uri = resolver.insert(folder, ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, fileName(track))
            put(MediaStore.MediaColumns.MIME_TYPE, "audio/mp4")
            put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_RINGTONES}/Homejam")
            put(MediaStore.MediaColumns.TITLE, track.title)
            put(MediaStore.Audio.AudioColumns.ARTIST, track.artist.name)
            put(MediaStore.Audio.AudioColumns.IS_RINGTONE, true)
            put(MediaStore.Audio.AudioColumns.IS_MUSIC, false)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }) ?: throw IOException("No place for the ringtone")
        try {
            (resolver.openOutputStream(uri) ?: throw IOException("No place for the ringtone")).use { output ->
                part.inputStream().use { it.copyTo(output) }
            }
            resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
            return uri
        } catch (e: IOException) {
            resolver.delete(uri, null, null)
            throw e
        }
    }

    /** The system shows it as the name of the ringtone. */
    fun fileName(track: Track): String {
        val name = "${track.artist.name} - ${track.title}".replace(FORBIDDEN, " ").replace(SPACES, " ").trim(' ', '.')
        return name.take(NAME).trim() + ".m4a"
    }

    private val FORBIDDEN = Regex("[\\p{Cntrl}\"*/:<>?\\\\|]")
    private val SPACES = Regex(" +")
    private const val NAME = 80
    private const val BUFFER = 64 * 1024
}
