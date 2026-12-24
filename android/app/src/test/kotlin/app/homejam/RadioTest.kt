package app.homejam

import app.homejam.net.ArtistRef
import app.homejam.net.Radio
import app.homejam.net.RadioEntry
import app.homejam.net.Track
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RadioTest {
    private fun track(id: Long) = Track(id, "video$id", "Song $id", ArtistRef(1, "Artist"))

    private fun entry(id: Long, state: String = "ready", result: String? = null, known: Boolean = true) =
        RadioEntry("video$id", "Song $id", state = state, result = result, track = if (known) track(id) else null)

    private fun radio(vararg entries: RadioEntry, seed: Track? = track(1)) = Radio(1, "Song 1", seed = seed, entries = entries.toList())

    private fun Pair<List<Track>, Int>.ids() = first.map(Track::id) to second

    @Test
    fun `a new radio begins with its song and what is ready`() {
        val radio = radio(entry(2), entry(3, "waiting"), entry(4, "loading", known = false))
        assertEquals(listOf(1L, 2L) to 0, radio.goOn().ids())
        assertEquals(listOf("video1", "video2", "video3", "video4"), radio.songs.map(RadioEntry::youtubeId))
    }

    @Test
    fun `goes on after what was heard`() {
        val radio = radio(entry(2, result = "heard"), entry(3, "waiting"), entry(4))
        assertEquals("the one that is ready first", listOf(1L, 2L, 4L) to 2, radio.goOn().ids())
        assertEquals(listOf(1L, 2L, 3L) to 2, radio(entry(2, result = "skipped"), entry(3, "waiting")).goOn().ids())
        assertEquals("all heard: new ones follow the first", listOf(1L) to 0, radio(entry(2, result = "heard")).goOn().ids())
    }

    @Test
    fun `plays the song the user picked`() {
        val radio = radio(entry(2), entry(3, "waiting"), entry(4, "waiting"))
        assertEquals(listOf(1L, 2L, 3L) to 2, radio.startAt(track(3)).ids())
        assertEquals(listOf(1L, 2L) to 0, radio.startAt(track(1)).ids())
    }

    @Test
    fun `its song may be gone`() {
        assertEquals(listOf(2L) to 0, radio(entry(2), seed = null).goOn().ids())
        assertTrue(radio(seed = null).goOn().first.isEmpty())
    }
}
