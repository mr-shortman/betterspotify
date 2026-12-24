package app.homejam.offline

import app.homejam.net.AppJson
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer

/** A track the user wants on this device. */
@Serializable
data class Download(val id: Long, val youtubeId: String, val coverId: String? = null)

/**
 * Downloads on the device: `audio/{youtube_id}.m4a`, `covers/{cover_id}_{size}.jpg`, the lists of the user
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

    fun cover(coverId: String, size: Int): File? =
        if (valid(coverId)) File(covers, "${coverId}_$size.jpg").takeIf(File::exists) else null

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

    fun saveCover(coverId: String, size: Int, write: (File) -> Unit) {
        require(valid(coverId))
        val part = File(covers, "${coverId}_$size.part")
        try {
            write(part)
            part.renameTo(File(covers, "${coverId}_$size.jpg"))
        } finally {
            part.delete()
        }
    }

    @Synchronized
    fun delete(youtubeId: String) {
        if (!valid(youtubeId)) return
        sizes.remove(youtubeId)
        File(audio, youtubeId + AUDIO).delete()
    }

    /** Several tracks can show the same cover, so covers go only when none of them is left. */
    @Synchronized
    fun deleteCoversExcept(coverIds: Set<String>) {
        for (file in covers.listFiles().orEmpty()) {
            if (file.extension == "jpg" && file.name.substringBeforeLast('_') !in coverIds) file.delete()
        }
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

    /** What still has to be loaded: the audio, or only the cover, which can change. */
    fun missing(): List<Download> {
        val here = covers.list().orEmpty().toSet()
        return readWanted().filterNot { has(it.youtubeId) && missingCovers(it, here).isEmpty() }
    }

    /** The sizes of its cover that are not here. */
    fun missingCovers(track: Download, here: Set<String> = covers.list().orEmpty().toSet()): List<Int> {
        val id = track.coverId?.takeIf(::valid) ?: return emptyList()
        return COVER_SIZES.filter { "${id}_$it.jpg" !in here }
    }

    private fun replace(file: File, text: String) {
        val part = File(root, file.name + ".part")
        part.writeText(text)
        if (!part.renameTo(file)) throw IOException("Could not write $file")
    }

    companion object {
        val COVER_SIZES = listOf(120, 600)
        private const val AUDIO = ".m4a"
        private val ID = Regex("[A-Za-z0-9_-]{1,64}")

        /** Ids come from the server and become file names. */
        fun valid(youtubeId: String): Boolean = ID.matches(youtubeId)
    }
}
