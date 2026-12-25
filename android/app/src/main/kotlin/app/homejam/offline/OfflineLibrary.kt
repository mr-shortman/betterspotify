package app.homejam.offline

import app.homejam.net.Album
import app.homejam.net.AlbumDetail
import app.homejam.net.ApiJson
import app.homejam.net.Artist
import app.homejam.net.ArtistDetail
import app.homejam.net.HomeData
import app.homejam.net.Page
import app.homejam.net.Playlist
import app.homejam.net.RecentItem
import app.homejam.net.SearchResult
import app.homejam.net.Track
import java.net.URLDecoder
import java.text.Collator
import java.text.Normalizer
import kotlinx.serialization.encodeToString

/**
 * What the pages show without a connection: answers to GET requests of `/api`, made from the downloads of this device (port of
 * `frontend/src/offline/answers.ts`). Lists only contain what is on the device.
 */
class OfflineLibrary(plan: OfflinePlan, private val stored: Set<String>) {
    private val sources = plan.sources
    private val collator: Collator = Collator.getInstance()

    /** Everything that can be played, each track once. */
    private val tracks = plan.wanted.filter { it.youtubeId in stored }

    private val playlists: List<Playlist> get() = sources.mapNotNull(OfflineSource::playlist)

    /** Downloaded albums as the server described them, others from the tracks that are here. */
    private val albums: List<AlbumDetail>
        get() {
            val whole = sources.mapNotNull(OfflineSource::albumDetail)
            val known = whole.map(AlbumDetail::id).toSet()
            val parts = tracks.filter { it.album != null }.groupBy { it.album!!.id }.filterKeys { it !in known }
                .map { (id, tracks) ->
                    val first = tracks.first()
                    AlbumDetail(
                        id, first.album!!.title, null, first.artist, tracks.size,
                        tracks.firstNotNullOfOrNull(Track::cover), false, tracks, tracks.sumOf { it.durationS ?: 0 },
                    )
                }
            return (whole + parts).sortedWith { a, b -> collator.compare(a.title, b.title) }
        }

    private val artists: List<Artist>
        get() = tracks.groupBy { it.artist.id }.map { (id, tracks) -> Artist(id, tracks.first().artist.name, tracks.size) }
            .sortedWith { a, b -> collator.compare(a.name, b.name) }

    private fun artist(id: Long): ArtistDetail? {
        val own = tracks.filter { it.artist.id == id }
        val albums = albums.filter { it.artist.id == id }
        val name = own.firstOrNull()?.artist?.name ?: albums.firstOrNull()?.artist?.name ?: return null
        return ArtistDetail(id, name, own.size, albums.map(AlbumDetail::album), emptyList(), own)
    }

    private fun page(query: Map<String, String>): Page<Track>? {
        if ("ids" in query || "q" in query) return null
        val sorted = when (query["sort"]) {
            "title" -> tracks.sortedWith { a, b -> collator.compare(a.title, b.title) }
            "artist" -> tracks.sortedWith { a, b -> collator.compare(a.artist.name, b.artist.name) }
            else -> tracks.sortedWith(compareByDescending<Track> { it.addedAt.orEmpty() }.thenByDescending(Track::id))
        }
        val start = (query["cursor"]?.toIntOrNull() ?: 0).coerceIn(0, sorted.size)
        val end = minOf(start + maxOf(1, query["limit"]?.toIntOrNull() ?: 50), sorted.size)
        return Page(sorted.subList(start, end), if (end < sorted.size) "$end" else null)
    }

    private fun search(text: String): SearchResult {
        val words = folded(text).split(' ').filter(String::isNotEmpty)
        fun matches(vararg fields: String?) =
            words.isNotEmpty() && words.all { word -> fields.any { it != null && word in folded(it) } }
        return SearchResult(
            tracks.filter { matches(it.title, it.artist.name, it.album?.title) }.take(20),
            artists.filter { matches(it.name) },
            albums.map(AlbumDetail::album).filter { matches(it.title) },
            playlists.filter { matches(it.name) },
        )
    }

    /** The rows of the last visit, as far as they are here. */
    private fun home(last: HomeData?): HomeData {
        val here = tracks.map(Track::id).toSet()
        val lists = playlists.map(Playlist::id).toSet()
        val albums = albums.map(AlbumDetail::id).toSet()
        val artists = tracks.map { it.artist.id }.toSet()
        fun only(tracks: List<Track>?) = tracks.orEmpty().filter { it.id in here }
        return HomeData(
            recent = last?.recent.orEmpty().filter {
                // A radio needs the server.
                when (it.type) {
                    "playlist" -> it.playlist?.id in lists
                    "album" -> it.album?.id in albums
                    "track" -> it.track?.id in here
                    RecentItem.LIKED -> source(OfflineSource.LIKED) != null
                    else -> false
                }
            },
            recentArtists = last?.recentArtists.orEmpty().filter { it.id in artists },
            recentlyAdded = page(mapOf("limit" to "20"))?.items.orEmpty(),
            playlists = playlists,
            rediscover = only(last?.rediscover),
            similar = last?.similar.orEmpty().map { it.copy(tracks = only(it.tracks)) }.filter { it.tracks.isNotEmpty() },
            albums = last?.albums.orEmpty().filter { it.id in albums },
            unheard = only(last?.unheard),
        )
    }

    private fun source(key: String) = sources.find { it.key == key }

    /**
     * The answer to [path]; [last] is what the server said last. Playlists and liked songs stay as they were, with everything
     * that is not here grayed out. Null when this device cannot answer.
     */
    fun answer(path: String, last: String?): String? {
        val query = path.substringAfter('?', "").split('&').filter { '=' in it }.associate {
            it.substringBefore('=') to URLDecoder.decode(it.substringAfter('='), "UTF-8")
        }
        val names = path.substringBefore('?').trim('/').split('/')
        if (names.size !in 2..3 || names[0] != "api") return last
        val id = names.getOrNull(2)?.toLongOrNull()
        return when (names[1] to names.size) {
            "home" to 2 -> encoded(home(last?.let(::readHome)))
            "tracks" to 2 -> encoded(page(query))
            "albums" to 2 -> encoded(albums.map(AlbumDetail::album))
            "albums" to 3 -> encoded(id?.let { source(OfflineSource.album(it))?.albumDetail }) ?: last
                ?: encoded(albums.find { it.id == id })
            "artists" to 2 -> encoded(artists)
            "artists" to 3 -> encoded(id?.let(::artist))
            "search" to 2 -> encoded(search(query["q"].orEmpty()))
            "likes" to 2 -> last ?: encoded(source(OfflineSource.LIKED)?.tracks)
            "playlists" to 2 -> last ?: if (query["scope"] == "library") encoded(playlists) else null
            "playlists" to 3 -> last ?: encoded(id?.let { source(OfflineSource.playlist(it))?.playlistDetail })
            else -> last
        }
    }

    private fun readHome(text: String): HomeData? = try {
        ApiJson.decodeFromString<HomeData>(text)
    } catch (_: IllegalArgumentException) {
        null
    }

    private inline fun <reified T : Any> encoded(value: T?): String? = value?.let { ApiJson.encodeToString(it) }

    private fun folded(text: String) =
        Normalizer.normalize(text, Normalizer.Form.NFD).replace(MARKS, "").lowercase()

    private companion object {
        val MARKS = Regex("\\p{Mn}+")
    }
}
