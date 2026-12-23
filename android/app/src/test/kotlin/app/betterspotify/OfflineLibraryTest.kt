package app.betterspotify

import app.betterspotify.net.Album
import app.betterspotify.net.AlbumDetail
import app.betterspotify.net.AlbumRef
import app.betterspotify.net.ApiJson
import app.betterspotify.net.ArtistDetail
import app.betterspotify.net.ArtistRef
import app.betterspotify.net.HomeData
import app.betterspotify.net.Page
import app.betterspotify.net.SearchResult
import app.betterspotify.net.Track
import app.betterspotify.net.Transport
import app.betterspotify.offline.OfflineLibrary
import app.betterspotify.offline.OfflinePlan
import app.betterspotify.offline.OfflineSource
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
