package app.homejam

import app.homejam.offline.Download
import app.homejam.offline.OfflineFiles
import java.io.File
import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class OfflineFilesTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val files by lazy { OfflineFiles(folder.root) }
    private val one = Download(1, "vid00000001", "cover000001")
    private val two = Download(2, "vid00000002")

    @Test
    fun `keeps complete files and finds them again`() {
        files.writeWanted(listOf(one, two))
        assertTrue(files.saveAudio(one.youtubeId) { it.writeText("music") })
        assertEquals(mapOf(one.youtubeId to 5L), files.stored())
        // Its cover is still missing.
        assertEquals(listOf(one, two), files.missing())
        assertEquals(listOf(120, 600), files.missingCovers(one))
        for (size in OfflineFiles.COVER_SIZES) files.saveCover("cover000001", size) { it.writeText("cover") }
        assertEquals(listOf(two), files.missing())
        assertEquals("music", OfflineFiles(folder.root).audio(one.youtubeId)?.readText())
    }

    @Test
    fun `leaves nothing of a broken download`() {
        files.writeWanted(listOf(one))
        assertThrows(IOException::class.java) {
            files.saveAudio(one.youtubeId) {
                it.writeText("mu")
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
            it.writeText("music")
            files.writeWanted(emptyList())
        }
        assertFalse(kept)
        assertFalse(files.has(one.youtubeId))
    }

    @Test
    fun `deletes tracks, covers that nobody needs and everything`() {
        files.writeWanted(listOf(one, two))
        files.writeState("{}")
        for (track in listOf(one, two)) files.saveAudio(track.youtubeId) { it.writeText("music") }
        for (id in listOf("cover000001", "_old_cover_")) files.saveCover(id, 120) { it.writeText("cover") }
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
}
