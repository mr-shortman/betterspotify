package app.homejam.offline

import app.homejam.net.Album
import app.homejam.net.AlbumDetail
import app.homejam.net.Page
import app.homejam.net.Playlist
import app.homejam.net.PlaylistDetail
import app.homejam.net.PlaylistEntry
import app.homejam.net.Track
import app.homejam.net.Transport
import app.homejam.net.get
import kotlinx.serialization.Serializable

/**
 * Something the user downloads as a whole; its tracks are what the server said last. The format on the disk is the one of
 * `frontend/src/offline/files.ts`, so the downloads of the app from before it was native are still there.
 */
@Serializable
data class OfflineSource(
    /** `liked`, or `playlist:{id}`, `album:{id}` and `track:{id}`. */
    val key: String,
    val name: String,
    val tracks: List<Track>,
    /** What the pages show of it without a connection; missing until the first refresh. */
    val playlist: Playlist? = null,
    val album: Album? = null,
) {
    val isSingle: Boolean get() = key.startsWith("track:")

    /** A playlist that the server does not know yet, see `Changes.kt`. */
    val isLocal: Boolean get() = key.startsWith("playlist:-")

    /** Asks the server what it contains now; an empty list of a single track means that the track is gone. */
    suspend fun refreshed(transport: Transport): OfflineSource {
        val id = key.substringAfter(':')
        return when (key.substringBefore(':')) {
            LIKED -> copy(tracks = transport.get("/api/likes"))
            "album" -> of(transport.get<AlbumDetail>("/api/albums/$id"))
            "track" -> transport.get<Page<Track>>("/api/tracks?ids=$id").items.firstOrNull()?.let(::of) ?: copy(tracks = emptyList())
            else -> of(transport.get<PlaylistDetail>("/api/playlists/$id"))
        }
    }

    val albumDetail: AlbumDetail?
        get() = album?.run {
            AlbumDetail(id, title, year, artist, tracks.size, coverYoutubeId, favorite, tracks, tracks.sumOf { it.durationS ?: 0 })
        }

    val playlistDetail: PlaylistDetail?
        get() = playlist?.run {
            PlaylistDetail(
                id, name, description, visibility, owner, trackCount, durationS, coverYoutubeIds, hasCustomCover, followed,
                isOwner, canAdd, canReorder, updatedAt = updatedAt,
                createdAt = createdAt, lastPlayedAt = lastPlayedAt,
                entries = tracks.mapIndexed { position, track -> PlaylistEntry(track, position, canRemove = isOwner) },
            )
        }

    companion object {
        const val LIKED = "liked"
        fun playlist(id: Long) = "playlist:$id"
        fun album(id: Long) = "album:$id"
        fun track(id: Long) = "track:$id"

        fun of(track: Track) = OfflineSource(track(track.id), track.title, listOf(track))
        fun of(detail: PlaylistDetail) =
            OfflineSource(playlist(detail.id), detail.name, detail.tracks, playlist = detail.playlist)
        fun of(detail: AlbumDetail) = OfflineSource(album(detail.id), detail.title, detail.tracks, album = detail.album)
    }
}

@Serializable
data class OfflinePlan(val userId: Long, val sources: List<OfflineSource> = emptyList()) {
    operator fun contains(key: String): Boolean = sources.any { it.key == key }

    fun with(source: OfflineSource): OfflinePlan = when (source.key) {
        in this -> copy(sources = sources.map { if (it.key == source.key) source else it })
        else -> copy(sources = sources + source)
    }

    fun without(key: String): OfflinePlan = copy(sources = sources.filterNot { it.key == key })

    /** Every wanted track once, in the order of the sources. */
    val wanted: List<Track> get() = sources.flatMap(OfflineSource::tracks).filter(Track::isReady).distinctBy(Track::youtubeId)
}
