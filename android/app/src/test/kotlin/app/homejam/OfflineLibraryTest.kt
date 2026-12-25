package app.homejam

import app.homejam.net.Album
import app.homejam.net.AlbumDetail
import app.homejam.net.AlbumRef
import app.homejam.net.ApiJson
import app.homejam.net.ArtistDetail
import app.homejam.net.ArtistRef
import app.homejam.net.HomeData
import app.homejam.net.Page
import app.homejam.net.RadioRef
import app.homejam.net.RecentArtist
import app.homejam.net.RecentItem
import app.homejam.net.SearchResult
import app.homejam.net.SimilarRow
import app.homejam.net.Track
import app.homejam.net.Transport
import app.homejam.offline.OfflineLibrary
import app.homejam.offline.OfflinePlan
import app.homejam.offline.OfflineSource
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OfflineLibraryTest {
    private fun song(id: Long, title: String, album: Long?) = Track(
        id, "yt$id", title, ArtistRef(album ?: 9, if (album == null) "Beyoncé" else "Queen"),
        album?.let { AlbumRef(it, "Opera") }, durationS = 100,
    )

    private val detail = AlbumDetail(
        5, "Opera", 1975, ArtistRef(5, "Queen"), 2, null, false,
        listOf(song(1, "Rhapsody", 5), song(2, "Not here", 5)), 200,
    )
    private val plan = OfflinePlan(1).with(OfflineSource.of(detail)).with(OfflineSource.of(song(3, "Halo", null)))
        .with(OfflineSource.of(song(4, "Under Pressure", 6)))
    private val library = OfflineLibrary(plan, setOf("yt1", "yt3", "yt4"))

    private inline fun <reified T> read(path: String, last: String? = null): T =
        ApiJson.decodeFromString(library.answer(path, last)!!)

    @Test
    fun `answers from the downloads`() {
        assertEquals(listOf(3L, 1L), read<Page<Track>>("/api/tracks?sort=title&limit=2").items.map(Track::id))
        val second = read<Page<Track>>("/api/tracks?sort=title&limit=2&cursor=2")
        assertEquals(listOf(4L), second.items.map(Track::id))
        assertNull(second.nextCursor)
        assertEquals(detail, read<AlbumDetail>("/api/albums/5"))
        assertEquals(setOf(5L, 6L), read<List<Album>>("/api/albums?sort=title").map(Album::id).toSet())
        assertEquals(listOf(3L), read<ArtistDetail>("/api/artists/9").tracks.map(Track::id))
        assertEquals(listOf(3L), read<SearchResult>("/api/search?q=beyonce%20halo&limit=8").tracks.map(Track::id))
        assertEquals(3, read<HomeData>("/api/home").recentlyAdded.size)
        val album = Album(5, "Opera", artist = ArtistRef(5, "Queen"))
        val elsewhere = album.copy(id = 77)
        val last = HomeData(
            recent = listOf(
                RecentItem("album", album = elsewhere), RecentItem("album", album = album), RecentItem(RecentItem.LIKED),
                RecentItem("track", track = song(2, "Not here", 5)), RecentItem("track", track = song(3, "Halo", null)),
                RecentItem("radio", radio = RadioRef(3, song(3, "Halo", null))),
            ),
            recentArtists = listOf(RecentArtist(9, "Beyoncé"), RecentArtist(77, "Elsewhere")),
            similar = listOf(SimilarRow(song(1, "Rhapsody", 5), listOf(song(2, "Not here", 5), song(3, "Halo", null)))),
            albums = listOf(elsewhere, album),
            radioSongs = listOf(song(3, "Halo", null)),
        )
        val home = read<HomeData>("/api/home", ApiJson.encodeToString(last))
        assertEquals(listOf("album-5", "track-3"), home.recent.map(RecentItem::key))
        assertEquals(listOf(9L), home.recentArtists.map(RecentArtist::id))
        assertEquals(listOf(3L), home.similar.single().tracks.map(Track::id))
        assertEquals(listOf(album), home.albums)
        assertTrue(home.radioSongs.isEmpty())
        assertTrue(read<List<Track>>("/api/likes", "[]").isEmpty())
        assertNull(library.answer("/api/likes", null))
        assertNull(library.answer("/api/party/users", null))
    }

    @Test
    fun `reads the lists of the app from before it was native`() {
        val old = """{"version": 1, "user_id": 4, "bytes": {}, "sources": [{"key": "liked", "type": "liked", "id": null,
            "name": "Liked", "tracks": [${ApiJson.encodeToString(song(1, "Rhapsody", 5))}]}]}"""
        val plan = ApiJson.decodeFromString<OfflinePlan>(old)
        assertEquals(4L, plan.userId)
        assertTrue(OfflineSource.LIKED in plan)
        assertEquals(listOf(1L), plan.wanted.map(Track::id))
    }

    @Test
    fun `wants every track once`() {
        val plan = OfflinePlan(1).with(OfflineSource(OfflineSource.LIKED, "Liked", listOf(track(1), track(2, ready = false))))
            .with(OfflineSource(OfflineSource.playlist(7), "Mix", listOf(track(1), track(3))))
        assertEquals(listOf(1L, 3L), plan.wanted.map(Track::id))
        assertEquals(listOf(1L, 3L), plan.without(OfflineSource.LIKED).wanted.map(Track::id))
    }

    @Test
    fun `asks for what a source is`() = runBlocking {
        val transport = object : Transport {
            override suspend fun send(method: String, path: String, body: JsonObject?) = when (path) {
                "/api/tracks?ids=3" -> ApiJson.encodeToString(Page(listOf(track(3))))
                else -> """{"items": []}"""
            }
        }
        assertEquals("Track 3", OfflineSource.of(track(3)).refreshed(transport).name)
        assertTrue(OfflineSource.of(track(4)).refreshed(transport).tracks.isEmpty())
    }
}
