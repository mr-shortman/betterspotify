package app.homejam

import app.homejam.net.Playlist
import app.homejam.net.UserRef
import app.homejam.ui.sortedPlaylists
import org.junit.Assert.assertEquals
import org.junit.Test

class PlaylistSortTest {
    private fun list(id: Long, name: String, played: String?) =
        Playlist(id, name, owner = UserRef(1, "ada"), createdAt = "2026-01-0${id}T00:00:00Z", lastPlayedAt = played)

    private val lists = listOf(
        list(1, "Rock", null), list(2, "chill", "2026-02-01T00:00:00Z"), list(3, "Jazz", null),
        list(4, "Techno", "2026-02-02T00:00:00Z"),
    )

    private fun ids(by: String) = sortedPlaylists(lists, by).map(Playlist::id)

    @Test
    fun `playlists never heard come last`() {
        assertEquals(listOf(4L, 2L, 1L, 3L), ids("played"))
        assertEquals(listOf(4L, 3L, 2L, 1L), ids("created"))
        assertEquals(listOf(2L, 3L, 1L, 4L), ids("name"))
        assertEquals(listOf(1L, 2L, 3L, 4L), ids("updated"))
    }
}
