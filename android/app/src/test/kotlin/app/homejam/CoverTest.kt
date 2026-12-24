package app.homejam

import app.homejam.net.ApiJson
import app.homejam.net.ArtistRef
import app.homejam.net.Track
import app.homejam.ringtone.Ringtones
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CoverTest {
    private fun read(fields: String) =
        ApiJson.decodeFromString<Track>("""{"id": 1, "youtube_id": "audio000001", "title": "T", "artist": {"id": 1, "name": "A"}$fields}""")

    @Test
    fun `a track shows its own cover, that of its audio or none`() {
        assertEquals("chosen00001", read(""", "has_cover": true, "cover_id": "chosen00001"""").cover)
        assertNull(read(""", "has_cover": false, "cover_id": null""").cover)
        // Stored before covers had an id, or from an older server.
        assertEquals("audio000001", read(""", "has_cover": true""").cover)
        assertNull(read("").cover)
    }

    @Test
    fun `the name of a ringtone is a file name`() {
        fun name(artist: String, title: String) = Ringtones.fileName(Track(1, "x", title, ArtistRef(1, artist)))
        assertEquals("AC DC - Back in Black.m4a", name("AC/DC", "Back in Black"))
        assertEquals("Björk - Jóga what.m4a", name("Björk", "Jóga: \"what\"?"))
        assertEquals(84, name("A", "x".repeat(300)).length)
    }
}
