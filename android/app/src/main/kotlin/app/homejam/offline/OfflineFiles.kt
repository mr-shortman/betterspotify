package app.homejam.offline

import app.homejam.net.AppJson
import java.io.File
import java.io.IOException
import java.io.OutputStream
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer

/** A track the user wants on this device. */
@Serializable
data class Download(val id: Long, val youtubeId: String, val coverId: String? = null)

/**
 * Downloads on the device: the songs in a [SongPlace], and always in the app `covers/{cover_id}_{size}.jpg`, the lists of
 * the user (`state.json`) and the tracks that should be here (`wanted.json`). A file is written next to its place and
 * renamed, so whatever has its final name is complete.
 *
 * The first place takes new songs. Earlier ones stay readable until [move] has emptied them, so a move may stop at any time.
 */
class OfflineFiles(private val root: File, places: List<SongPlace> = emptyList(), private val remember: (List<String>) -> Unit = {}) {
    private class Song(val place: SongPlace, val size: Long)

    private val covers = File(root, "covers")
    private val state = File(root, "state.json")
    private val wanted = File(root, "wanted.json")
    private val app = places.find { it.id == AppPlace.ID } ?: AppPlace(File(root, "audio"))

    @Volatile
    private var places: List<SongPlace> = places.ifEmpty { listOf(app) }

    /** The player asks for every request it makes, so the names are kept in memory. */
    @Volatile
    private var songs: Map<String, Song> = emptyMap()

    /** Whether the current place can be reached. */
    @Volatile
    var reachable = true
        private set

    /** Earlier places with trouble; the next start of the app tries them again. */
    private val stuck = mutableSetOf<String>()

    @Volatile
    private var toMove = false
    private val moving = Any()

    init {
        covers.mkdirs()
        rescan()
    }

    /** Where new songs go. */
    val place: SongPlace get() = places.first()

    /** Looks at the places again: the card may be gone, or back. */
    @Synchronized
    fun rescan() {
        val lists = places.map { it to it.list() }
        reachable = lists.first().second != null
        songs = buildMap {
            for ((place, sizes) in lists) for ((id, size) in sizes.orEmpty()) putIfAbsent(id, Song(place, size))
        }
        toMove = reachable && lists.drop(1).any { (place, sizes) -> sizes != null && place.id !in stuck }
    }

    /** Uses [next] from now on. */
    @Synchronized
    fun use(next: SongPlace) {
        stuck.clear()
        change(listOf(next) + places.filter { it.id != next.id })
        rescan()
    }

    /** Uses the storage of the app from now on. */
    fun useApp() = use(app)

    /** The folder that was made in what the user picked before, for example to go back to it. */
    @Synchronized
    fun findPlace(matches: (SongPlace) -> Boolean): SongPlace? = places.find { matches(it) && it.list() != null }

    /** Forgets a place without touching it. */
    @Synchronized
    fun drop(place: SongPlace) = change(places.filter { it === places.first() || it.id != place.id })

    fun placeIds(): List<String> = places.map(SongPlace::id)

    private fun change(next: List<SongPlace>) {
        places = next
        remember(next.map(SongPlace::id))
    }

    fun hasToMove(): Boolean = toMove

    /** Brings the songs of earlier places into the current one. [goOn] is asked before every song. */
    fun move(goOn: () -> Boolean, left: (SongPlace) -> Unit): Unit = synchronized(moving) {
        val target = place
        for (old in places.drop(1)) {
            var complete = true
            for (id in old.list()?.keys ?: continue) {
                if (!goOn() || place !== target) return
                try {
                    val song = songs[id]
                    if (song != null && song.place !== target) copy(id, old, target)
                    old.delete(id)
                } catch (e: IOException) {
                    if (isFull(e)) throw e
                    // Removed by the user meanwhile: nothing is lost.
                    if (has(id)) complete = false
                }
            }
            if (place !== target) return
            if (complete) {
                old.leave()
                drop(old)
                left(old)
            } else if (target.list() != null) {
                synchronized(this) { stuck += old.id }
            }
        }
        rescan()
    }

    private fun copy(youtubeId: String, from: SongPlace, to: SongPlace) {
        val part = to.begin(youtubeId)
        try {
            from.read(youtubeId).use { it.copyTo(part.output) }
            synchronized(this) { songs = songs + (youtubeId to Song(to, part.finish())) }
        } catch (e: IOException) {
            part.drop()
            throw e
        }
    }

    fun has(youtubeId: String): Boolean = youtubeId in songs

    /** Size in bytes by YouTube id. */
    fun stored(): Map<String, Long> = songs.mapValues { it.value.size }

    /** Address of the song for the player. */
    fun audio(youtubeId: String): String? = try {
        songs[youtubeId]?.place?.address(youtubeId)
    } catch (_: IOException) {
        null
    }

    fun cover(coverId: String, size: Int): File? =
        if (valid(coverId)) File(covers, "${coverId}_$size.jpg").takeIf(File::exists) else null

    /** Lets [write] fill the file; false when the track was given up meanwhile. */
    fun saveAudio(youtubeId: String, write: (OutputStream) -> Unit): Boolean {
        require(valid(youtubeId))
        val target = place
        val part = target.begin(youtubeId)
        var done = false
        try {
            write(part.output)
            synchronized(this) {
                if (readWanted().none { it.youtubeId == youtubeId }) return false
                songs = songs + (youtubeId to Song(target, part.finish()))
                done = true
            }
            return true
        } finally {
            if (!done) part.drop()
        }
    }

    fun saveCover(coverId: String, size: Int, write: (OutputStream) -> Unit) {
        require(valid(coverId))
        val part = File(covers, "${coverId}_$size.part")
        try {
            part.outputStream().use(write)
            part.renameTo(File(covers, "${coverId}_$size.jpg"))
        } finally {
            part.delete()
        }
    }

    @Synchronized
    fun delete(youtubeId: String) {
        if (!valid(youtubeId)) return
        songs = songs - youtubeId
        for (place in places) place.delete(youtubeId)
    }

    /** Several tracks can show the same cover, so covers go only when none of them is left. */
    @Synchronized
    fun deleteCoversExcept(coverIds: Set<String>) {
        for (file in covers.listFiles().orEmpty()) {
            if (file.extension == "jpg" && file.name.substringBeforeLast('_') !in coverIds) file.delete()
        }
    }

    /** The choice of the place stays: it belongs to the device. */
    @Synchronized
    fun clear() {
        songs = emptyMap()
        state.delete()
        wanted.delete()
        for (place in places) place.list()?.keys?.forEach(place::delete)
        covers.listFiles()?.forEach(File::delete)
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
        private val ID = Regex("[A-Za-z0-9_-]{1,64}")

        /** Ids come from the server and become file names. */
        fun valid(youtubeId: String): Boolean = ID.matches(youtubeId)
    }
}
