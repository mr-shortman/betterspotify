package app.betterspotify.offline

import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer

import app.betterspotify.net.AppJson

/** A track the page wants on this device. */
@Serializable
data class Download(val id: Long, val youtubeId: String, val hasCover: Boolean)

/**
 * Downloads on the device (SPEC §5.1): `audio/{youtube_id}.m4a`, `covers/{youtube_id}_{size}.jpg`, the lists of the page
 * (`state.json`) and the tracks that should be here (`wanted.json`). A file is written next to its place and renamed, so
 * whatever has its final name is complete.
 */
class OfflineFiles(private val root: File) {
    private val audio = File(root, "audio")
    private val covers = File(root, "covers")
    private val state = File(root, "state.json")
    private val wanted = File(root, "wanted.json")

    /** The player asks for every request it makes, so the names are kept in memory. */
    private val sizes = ConcurrentHashMap<String, Long>()

    init {
        audio.mkdirs()
        covers.mkdirs()
        for (file in audio.listFiles().orEmpty()) {
            if (file.name.endsWith(AUDIO)) sizes[file.name.removeSuffix(AUDIO)] = file.length() else file.delete()
        }
    }

    fun has(youtubeId: String): Boolean = sizes.containsKey(youtubeId)

    /** Size in bytes by YouTube id. */
    fun stored(): Map<String, Long> = sizes.toMap()

    fun audio(youtubeId: String): File? = if (has(youtubeId)) File(audio, youtubeId + AUDIO) else null

    fun cover(youtubeId: String, size: Int): File? =
        if (valid(youtubeId)) File(covers, "${youtubeId}_$size.jpg").takeIf(File::exists) else null

    /** Lets [write] fill the file; false when the track was given up meanwhile. */
    fun saveAudio(youtubeId: String, write: (File) -> Unit): Boolean {
        require(valid(youtubeId))
        val part = File(audio, "$youtubeId.part")
        try {
            write(part)
            synchronized(this) {
                if (readWanted().none { it.youtubeId == youtubeId }) return false
                val target = File(audio, youtubeId + AUDIO)
                if (!part.renameTo(target)) throw IOException("Could not rename $part")
                sizes[youtubeId] = target.length()
            }
            return true
        } finally {
            part.delete()
        }
    }

    fun saveCover(youtubeId: String, size: Int, write: (File) -> Unit) {
        require(valid(youtubeId))
        val part = File(covers, "${youtubeId}_$size.part")
        try {
            write(part)
            part.renameTo(File(covers, "${youtubeId}_$size.jpg"))
        } finally {
            part.delete()
        }
    }

    @Synchronized
    fun delete(youtubeId: String) {
        if (!valid(youtubeId)) return
        sizes.remove(youtubeId)
        File(audio, youtubeId + AUDIO).delete()
        for (size in COVER_SIZES) File(covers, "${youtubeId}_$size.jpg").delete()
    }

    @Synchronized
    fun clear() {
        sizes.clear()
        state.delete()
        wanted.delete()
        for (folder in listOf(audio, covers)) folder.listFiles()?.forEach(File::delete)
    }

    @Synchronized
    fun readState(): String? = if (state.exists()) state.readText() else null

    @Synchronized
    fun writeState(json: String) = replace(state, json)

    @Synchronized
    fun readWanted(): List<Download> = try {
        if (wanted.exists()) AppJson.decodeFromString(ListSerializer(Download.serializer()), wanted.readText()) else emptyList()
    } catch (_: IllegalArgumentException) {
        emptyList()
    }

    @Synchronized
    fun writeWanted(tracks: List<Download>) =
        replace(wanted, AppJson.encodeToString(ListSerializer(Download.serializer()), tracks.filter { valid(it.youtubeId) }))

    fun missing(): List<Download> = readWanted().filterNot { has(it.youtubeId) }

    private fun replace(file: File, text: String) {
        val part = File(root, file.name + ".part")
        part.writeText(text)
        if (!part.renameTo(file)) throw IOException("Could not write $file")
    }

    companion object {
        val COVER_SIZES = listOf(120, 600)
        private const val AUDIO = ".m4a"
        private val ID = Regex("[A-Za-z0-9_-]{1,64}")

        /** Ids come from the page and become file names. */
        fun valid(youtubeId: String): Boolean = ID.matches(youtubeId)
    }
}
