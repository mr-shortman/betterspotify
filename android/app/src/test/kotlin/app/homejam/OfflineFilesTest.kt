package app.homejam

import android.system.ErrnoException
import android.system.OsConstants
import app.homejam.offline.AppPlace
import app.homejam.offline.Download
import app.homejam.offline.OfflineFiles
import app.homejam.offline.SongPlace
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.net.URI

class OfflineFilesTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val files by lazy { OfflineFiles(folder.root) }
    private fun OutputStream.text(text: String) = write(text.toByteArray())
    private fun OfflineFiles.text(youtubeId: String) = audio(youtubeId)?.let { File(URI(it)).readText() }
    private val one = Download(1, "vid00000001", "cover000001")
    private val two = Download(2, "vid00000002")

    @Test
    fun `keeps complete files and finds them again`() {
        files.writeWanted(listOf(one, two))
        assertTrue(files.saveAudio(one.youtubeId) { it.text("music") })
        assertEquals(mapOf(one.youtubeId to 5L), files.stored())
        // Its cover is still missing.
        assertEquals(listOf(one, two), files.missing())
        assertEquals(listOf(120, 600), files.missingCovers(one))
        for (size in OfflineFiles.COVER_SIZES) files.saveCover("cover000001", size) { it.text("cover") }
        assertEquals(listOf(two), files.missing())
        assertEquals("music", OfflineFiles(folder.root).text(one.youtubeId))
    }

    @Test
    fun `leaves nothing of a broken download`() {
        files.writeWanted(listOf(one))
        assertThrows(IOException::class.java) {
            files.saveAudio(one.youtubeId) {
                it.text("mu")
                throw IOException("connection lost")
            }
        }
        assertFalse(files.has(one.youtubeId))
        assertEquals(0, File(folder.root, "audio").list()?.size)
    }

    @Test
    fun `drops a track that was given up while it was loading`() {
        files.writeWanted(listOf(one))
        val kept = files.saveAudio(one.youtubeId) {
            it.text("music")
            files.writeWanted(emptyList())
        }
        assertFalse(kept)
        assertFalse(files.has(one.youtubeId))
    }

    @Test
    fun `deletes tracks, covers that nobody needs and everything`() {
        files.writeWanted(listOf(one, two))
        files.writeState("{}")
        for (track in listOf(one, two)) files.saveAudio(track.youtubeId) { it.text("music") }
        for (id in listOf("cover000001", "_old_cover_")) files.saveCover(id, 120) { it.text("cover") }
        files.delete(one.youtubeId)
        assertNull(files.audio(one.youtubeId))
        // Another track may show the same one.
        files.deleteCoversExcept(setOf("cover000001"))
        assertEquals("cover", files.cover("cover000001", 120)?.readText())
        assertNull(files.cover("_old_cover_", 120))
        files.clear()
        assertNull(files.readState())
        assertTrue(files.stored().isEmpty())
        assertTrue(files.readWanted().isEmpty())
    }

    @Test
    fun `accepts no paths as ids`() {
        files.writeWanted(listOf(Download(1, "../../settings"), one))
        assertEquals(listOf(one), files.readWanted())
        assertNull(files.cover("../state", 120))
        assertThrows(IllegalArgumentException::class.java) { files.saveAudio("../x") {} }
    }

    /** A folder on a memory card. */
    private inner class Card(private val name: String) : SongPlace by AppPlace(File(folder.root, name)) {
        private val place = AppPlace(File(folder.root, name))
        override val id = name
        var inserted = true
        var broken: String? = null
        var full = false
        var left = false

        override fun list() = if (inserted) place.list() else null

        override fun begin(youtubeId: String) = if (full) throw IOException(ErrnoException("write", OsConstants.ENOSPC)) else place.begin(youtubeId)

        override fun read(youtubeId: String) = if (youtubeId == broken) throw IOException("bad block") else place.read(youtubeId)

        override fun leave() {
            left = true
        }
    }

    private fun fill() {
        files.writeWanted(listOf(one, two))
        for (track in listOf(one, two)) files.saveAudio(track.youtubeId) { it.text(track.youtubeId) }
    }

    @Test
    fun `moves the songs to another place and back`() {
        fill()
        val card = Card("card")
        files.use(card)
        assertTrue(files.hasToMove())
        assertEquals(one.youtubeId, files.text(one.youtubeId))
        files.move({ true }, {})
        assertFalse(files.hasToMove())
        assertEquals(setOf(one.youtubeId, two.youtubeId), card.list()?.keys)
        assertEquals(0, File(folder.root, "audio").list()?.size)
        assertEquals(two.youtubeId, files.text(two.youtubeId))

        files.useApp()
        files.move({ true }, {})
        assertTrue(card.left)
        assertEquals(listOf(AppPlace.ID), files.placeIds())
        assertEquals(one.youtubeId, files.text(one.youtubeId))
        assertEquals(2, File(folder.root, "audio").list()?.size)
    }

    @Test
    fun `goes on with a move after a restart`() {
        fill()
        var remembered = emptyList<String>()
        val card = Card("card")
        val before = OfflineFiles(folder.root, listOf(AppPlace(File(folder.root, "audio")))) { remembered = it }
        before.use(card)
        var songs = 0
        before.move({ songs++ == 0 }, {})
        assertEquals(1, card.list()?.size)
        assertEquals(listOf("card", AppPlace.ID), remembered)

        val after = OfflineFiles(folder.root, listOf(card, AppPlace(File(folder.root, "audio"))))
        assertEquals(2, after.stored().size)
        assertTrue(after.hasToMove())
        after.move({ true }, {})
        assertEquals(2, card.list()?.size)
        assertEquals(listOf("card"), after.placeIds())
    }

    @Test
    fun `keeps the songs when the new place is full`() {
        fill()
        val card = Card("card").apply { full = true }
        files.use(card)
        assertThrows(IOException::class.java) { files.move({ true }, {}) }
        assertEquals(2, files.stored().size)
        assertEquals(one.youtubeId, files.text(one.youtubeId))
    }

    @Test
    fun `leaves a song that cannot be read where it is`() {
        val card = Card("card")
        files.use(card)
        fill()
        card.broken = one.youtubeId
        files.useApp()
        files.move({ true }, {})
        assertEquals(setOf(one.youtubeId), card.list()?.keys)
        assertFalse(card.left)
        // Not again and again.
        assertFalse(files.hasToMove())
        assertEquals(2, files.stored().size)
    }

    @Test
    fun `waits for a card that is gone`() {
        val card = Card("card")
        files.use(card)
        fill()
        card.inserted = false
        files.rescan()
        assertFalse(files.reachable)
        assertFalse(files.has(one.youtubeId))
        files.writeWanted(listOf(two))
        card.inserted = true
        files.rescan()
        assertTrue(files.reachable)
        assertEquals(setOf(one.youtubeId, two.youtubeId), files.stored().keys)
    }
}
