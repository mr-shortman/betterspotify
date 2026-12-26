package app.homejam.net

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNamingStrategy

/** What the server sends and gets: snake_case names. */
val ApiJson = Json {
    ignoreUnknownKeys = true
    encodeDefaults = true
    // A value of a newer server becomes the default.
    coerceInputValues = true
    namingStrategy = JsonNamingStrategy.SnakeCase
}

// The types of the API, limited to what the app uses. Mirror of `frontend/src/lib/types.ts`.

@Serializable
data class UserRef(val id: Long, val username: String)

@Serializable
data class Me(
    val id: Long,
    val username: String,
    val role: String = "user",
    val theme: String = "system",
    val color: String = "cover",
    val normalizeVolume: Boolean = true,
    /** 0 is off. */
    val crossfadeS: Int = 0,
    val importPrivate: Boolean = false,
    /** Whether the radios stand among the playlists. */
    val showRadios: Boolean = true,
    /** The smart shuffle adds one song after this many of the list. */
    val smartShuffleEvery: Int = 3,
)

@Serializable
data class Login(val token: String, val user: Me)

@Serializable
data class ArtistRef(val id: Long, val name: String)

@Serializable
data class AlbumRef(val id: Long, val title: String)

/** OKLCH hue in degrees and how colorful the cover is, from 0 (gray) to 1. */
@Serializable
data class CoverColor(val hue: Double, val saturation: Double)

@Serializable
data class TrackCut(val sourceId: String)

@Serializable
data class SourceAudio(
    val codec: String,
    val bitrateKbps: Int? = null,
    val sampleRate: Int? = null,
    val bitDepth: Int? = null,
    val channels: Int? = null,
    val sizeBytes: Long,
    val lossless: Boolean,
    val flac: Boolean,
) {
    val format: String
        get() = listOfNotNull(
            codec.uppercase(), bitDepth?.let { "$it bit" }, sampleRate?.let { "$it Hz" }, bitrateKbps?.let { "$it kbps" },
        ).joinToString(" · ")
}

@Serializable
data class Track(
    val id: Long,
    val youtubeId: String,
    val title: String,
    val artist: ArtistRef,
    val album: AlbumRef? = null,
    val year: Int? = null,
    val durationS: Int? = null,
    val status: String = "ready",
    /** Read [cover] instead: this one is missing in what a device stored before 2026-12-24 and in older servers. */
    val coverId: String? = null,
    val hasCover: Boolean = false,
    val coverColor: CoverColor? = null,
    val gainDb: Double? = null,
    val liked: Boolean = false,
    /** Missing in what a device stored long ago. */
    val addedAt: String? = null,
    val soundcloudUrl: String? = null,
    val uploaded: Boolean = false,
    val cut: TrackCut? = null,
    val private: Boolean = false,
    /** Loaded by the radio; it disappears unless the user keeps it. */
    val temporary: Boolean = false,
    val canDelete: Boolean = false,
    val canMakePrivate: Boolean = false,
    val sourceAudio: SourceAudio? = null,
    val streamCodec: String? = null,
    val streamBitrateKbps: Int? = null,
    val recordingId: String? = null,
    val isrc: String? = null,
) {
    val isReady: Boolean get() = status == "ready"

    /** The id of the picture it shows ([MediaPath.cover]). */
    val cover: String? get() = coverId ?: youtubeId.takeIf { hasCover }
    val durationMs: Long get() = (durationS ?: 0) * 1000L

    /** Where it comes from; null for an own file. */
    val sourceUrl: String?
        get() = if (uploaded) null else soundcloudUrl ?: youtubeUrl(cut?.sourceId ?: youtubeId)

    companion object {
        /** Stands in for a track the server no longer knows, so that queue and index still match. */
        fun placeholder(id: Long) = Track(id, "", "–", ArtistRef(0, "–"), status = "failed")
    }
}

fun youtubeUrl(youtubeId: String): String = "https://www.youtube.com/watch?v=$youtubeId"

@Serializable
data class Page<T>(val items: List<T>, val nextCursor: String? = null)

/** A cover on the server that suits a track; [kind] is `original`, `album` or `current`. */
@Serializable
data class CoverChoice(val coverId: String, val kind: String, val title: String)

/** A cover on YouTube Music; [kind] is `album`, `ep`, `single` or `song`. */
@Serializable
data class FoundCover(val url: String, val kind: String, val title: String, val artist: String = "", val year: Int? = null)

@Serializable
data class Artist(val id: Long, val name: String, val trackCount: Int = 0)

@Serializable
data class ArtistDetail(
    val id: Long,
    val name: String,
    val trackCount: Int = 0,
    val albums: List<Album> = emptyList(),
    val appearsOn: List<Album> = emptyList(),
    val tracks: List<Track> = emptyList(),
)

@Serializable
data class Album(
    val id: Long,
    val title: String,
    val year: Int? = null,
    val artist: ArtistRef,
    val trackCount: Int = 0,
    /** A cover id ([Track.cover]); the name is older than those. */
    val coverYoutubeId: String? = null,
    val favorite: Boolean = false,
)

@Serializable
data class AlbumDetail(
    val id: Long,
    val title: String,
    val year: Int? = null,
    val artist: ArtistRef,
    val trackCount: Int = 0,
    val coverYoutubeId: String? = null,
    val favorite: Boolean = false,
    val tracks: List<Track> = emptyList(),
    val durationS: Int = 0,
) {
    val album: Album get() = Album(id, title, year, artist, tracks.size, coverYoutubeId, favorite)
}

@Serializable
data class Playlist(
    val id: Long,
    val name: String,
    val description: String = "",
    val visibility: String = "private",
    val owner: UserRef,
    val trackCount: Int = 0,
    val durationS: Int = 0,
    val coverYoutubeIds: List<String> = emptyList(),
    val hasCustomCover: Boolean = false,
    val followed: Boolean = false,
    val isOwner: Boolean = false,
    val canAdd: Boolean = false,
    val canReorder: Boolean = false,
    val updatedAt: String = "",
    val createdAt: String = "",
    /** When this user last heard a song out of it, null: never. */
    val lastPlayedAt: String? = null,
)

@Serializable
data class PlaylistEntry(
    val track: Track,
    val position: Int = 0,
    val addedAt: String = "",
    val canRemove: Boolean = false,
)

@Serializable
data class PlaylistDetail(
    val id: Long,
    val name: String,
    val description: String = "",
    val visibility: String = "private",
    val owner: UserRef,
    val trackCount: Int = 0,
    val durationS: Int = 0,
    val coverYoutubeIds: List<String> = emptyList(),
    val hasCustomCover: Boolean = false,
    val followed: Boolean = false,
    val isOwner: Boolean = false,
    val canAdd: Boolean = false,
    val canReorder: Boolean = false,
    val updatedAt: String = "",
    val createdAt: String = "",
    val lastPlayedAt: String? = null,
    val entries: List<PlaylistEntry> = emptyList(),
) {
    val tracks: List<Track> get() = entries.map(PlaylistEntry::track)
    val playlist: Playlist
        get() = Playlist(
            id, name, description, visibility, owner, trackCount, durationS, coverYoutubeIds, hasCustomCover, followed,
            isOwner, canAdd, canReorder, updatedAt, createdAt, lastPlayedAt,
        )
}

/** A playlist of the library that has a certain track. */
@Serializable
data class TrackPlaylist(val playlistId: Long, val canRemove: Boolean = false)

@Serializable
data class PlaylistMerge(val playlist: Playlist, val added: Int = 0, val skipped: Int = 0)

/** Something the user heard last, grouped by where it came from. The field with the name of the [type] is set; `liked` has none. */
@Serializable
data class RecentItem(
    val type: String,
    val playlist: Playlist? = null,
    val album: Album? = null,
    val radio: RadioRef? = null,
    val track: Track? = null,
) {
    val key: String get() = "$type-${playlist?.id ?: album?.id ?: radio?.seedTrackId ?: track?.id}"

    companion object {
        const val LIKED = "liked"
    }
}

/** With the cover of the song that was heard last. */
@Serializable
data class RecentArtist(val id: Long, val name: String, val coverId: String? = null)

/** What sounds like a song the user heard. */
@Serializable
data class SimilarRow(val seed: Track, val tracks: List<Track> = emptyList())

@Serializable
data class HomeData(
    val recent: List<RecentItem> = emptyList(),
    val recentArtists: List<RecentArtist> = emptyList(),
    val recentlyAdded: List<Track> = emptyList(),
    val playlists: List<Playlist> = emptyList(),
    val rediscover: List<Track> = emptyList(),
    val similar: List<SimilarRow> = emptyList(),
    /** Of the library, but not heard for a month. */
    val albums: List<Album> = emptyList(),
    val unheard: List<Track> = emptyList(),
    /** Good songs to begin a radio with. */
    val radioSongs: List<Track> = emptyList(),
) {
    val isEmpty: Boolean
        get() = recent.isEmpty() && recentlyAdded.isEmpty() && playlists.isEmpty() && rediscover.isEmpty()
}

// --- radio -------------------------------------------------------------------------------------------------

@Serializable
data class RadioEntry(
    val youtubeId: String,
    val title: String,
    val artists: List<String> = emptyList(),
    val thumbnailUrl: String? = null,
    /** `waiting`, `loading` or `ready`. */
    val state: String = "waiting",
    /** Not in the library when it was suggested. */
    val new: Boolean = false,
    /** `heard`, `skipped` or null. */
    val result: String? = null,
    /** As soon as the song can be played. */
    val track: Track? = null,
)

@Serializable
data class Radio(
    /** The track it began with; also the id of the player context. */
    val seedTrackId: Long,
    val title: String,
    val artist: String = "",
    /** The suggestions are still being looked for. */
    val starting: Boolean = false,
    /** So are the ones the user asked for with "More songs". */
    val extending: Boolean = false,
    /** So are other songs, after the user chose a mood or skipped several. */
    val renewing: Boolean = false,
    /** One of [MOODS]: what it sounds like compared with its song. */
    val mood: String = MOODS.first(),
    /** The song was analyzed, so that a mood can be chosen. False as well when the server knows no moods yet. */
    val hasMoods: Boolean = false,
    /** So many songs, the first one included, are not in the library. Null: the server cannot keep or extend a whole radio yet. */
    val unkept: Int? = null,
    /** `youtube_blocked`, `youtube_unavailable`, `no_match`, `no_songs` or null. */
    val notice: String? = null,
    /** The user does not want to see it among the playlists. */
    val hidden: Boolean = false,
    /** Always the first song, not one of the entries; null when it was deleted. */
    val seed: Track? = null,
    /** In the order they play, then those that wait. */
    val entries: List<RadioEntry> = emptyList(),
) {
    val path get() = path(seedTrackId)

    /** All songs of its page. The first one can come from another radio, and can be kept as well then. */
    val songs: List<RadioEntry>
        get() {
            val first = seed?.let { RadioEntry(it.youtubeId, it.title, listOf(it.artist.name), state = "ready", new = it.temporary, track = it) }
            return (listOfNotNull(first) + entries).distinctBy(RadioEntry::youtubeId)
        }

    /**
     * The queue that plays [track], and its place in there. Only what the server already handed over: songs of the library that
     * still wait would fill the queue, and nothing new would be loaded.
     */
    fun startAt(track: Track): Pair<List<Track>, Int> {
        val tracks = playable(track)
        return tracks to tracks.indexOfFirst { it.id == track.id }
    }

    /** Goes on after what was heard already, or begins with the song of the radio. */
    fun goOn(): Pair<List<Track>, Int> {
        val begun = entries.any { it.result != null }
        val left = entries.filter { it.track != null && it.result == null }
        val next = (left.firstOrNull { it.state == "ready" } ?: left.firstOrNull())?.track
        if (begun && next != null) return startAt(next)
        // All of them were heard: only the first song, so that new ones follow it.
        return (if (begun) playable().take(1) else playable()) to 0
    }

    private fun playable(also: Track? = null): List<Track> =
        listOfNotNull(seed) + entries.filter { it.state == "ready" || it.track?.id == also?.id }.mapNotNull(RadioEntry::track)

    companion object {
        /** Starts one. */
        const val START = "/api/radio"

        val MOODS = listOf("same", "sadder", "happier", "calmer", "harder")

        fun path(seedTrackId: Long) = "${RadioRef.PATH}/$seedTrackId"
    }
}

/** A radio among the playlists, the last one started first. */
@Serializable
data class RadioRef(val seedTrackId: Long, val seed: Track) {
    companion object {
        const val PATH = "/api/radios"
    }
}

// --- search and imports ------------------------------------------------------------------------------------

@Serializable
data class SearchResult(
    val tracks: List<Track> = emptyList(),
    val artists: List<Artist> = emptyList(),
    val albums: List<Album> = emptyList(),
    val playlists: List<Playlist> = emptyList(),
) {
    val isEmpty: Boolean get() = tracks.isEmpty() && artists.isEmpty() && albums.isEmpty() && playlists.isEmpty()
}

/** `status`: `ready`, `not_analyzed`, `not_ready` or `off`. */
@Serializable
data class SoundSearchResult(val status: String = "ready", val tracks: List<Track> = emptyList())

@Serializable
data class SimilarTracks(val analyzed: Boolean = true, val items: List<Track> = emptyList())

@Serializable
data class YtMusicTrack(
    val youtubeId: String? = null,
    val title: String,
    val artists: List<String> = emptyList(),
    val album: String? = null,
    val durationS: Int? = null,
    val thumbnailUrl: String? = null,
    val existingTrackId: Long? = null,
)

@Serializable
data class YtMusicRelease(
    val browseId: String,
    val title: String,
    val artists: List<String> = emptyList(),
    val kind: String = "album",
    val year: Int? = null,
    val thumbnailUrl: String? = null,
    /** On the page of an artist: whether the library has `all` or `some` of its songs. Older servers do not say it. */
    val imported: String? = null,
) {
    val isImported: Boolean get() = imported == "all"
}

@Serializable
data class YtMusicAlbum(
    val browseId: String,
    val title: String,
    val artists: List<String> = emptyList(),
    val year: Int? = null,
    val thumbnailUrl: String? = null,
    val tracks: List<YtMusicTrack> = emptyList(),
)

@Serializable
data class YtMusicArtistRef(val channelId: String, val name: String, val thumbnailUrl: String? = null)

@Serializable
data class YtMusicArtist(
    val channelId: String,
    val name: String,
    val releases: List<YtMusicRelease> = emptyList(),
    val maxImportReleases: Int = 0,
    /** There are more releases than the server lists. */
    val truncated: Boolean = false,
) {
    /** What the library does not have completely, albums first. */
    val missing: List<String>
        get() = releases.filter { !it.isImported }.sortedBy { listOf("album", "ep", "single").indexOf(it.kind) }.map { it.browseId }

    /** Everything that is missing, as far as one import can take it. */
    val preselected: Set<String> get() = missing.take(maxImportReleases).toSet()
    val isComplete: Boolean get() = missing.isEmpty() && releases.isNotEmpty()
}

@Serializable
data class YtMusicSearchResult(
    val songs: List<YtMusicTrack> = emptyList(),
    val albums: List<YtMusicRelease> = emptyList(),
    val artists: List<YtMusicArtistRef> = emptyList(),
) {
    val isEmpty: Boolean get() = songs.isEmpty() && albums.isEmpty() && artists.isEmpty()
}

/** A regular YouTube video in the search. */
@Serializable
data class YoutubeVideo(
    val youtubeId: String,
    val title: String,
    val channel: String = "",
    val durationS: Int? = null,
    val thumbnailUrl: String? = null,
    val existingTrackId: Long? = null,
)

/** A song on SoundCloud in the search. */
@Serializable
data class SoundcloudTrack(
    val url: String,
    val title: String,
    val channel: String = "",
    val durationS: Int? = null,
    val thumbnailUrl: String? = null,
    val existingTrackId: Long? = null,
)

@Serializable
data class VideoPreview(
    val youtubeId: String,
    val title: String,
    val artist: String,
    val durationS: Int? = null,
    val thumbnailUrl: String? = null,
    val existingTrackId: Long? = null,
)

@Serializable
data class PlaylistPreview(val title: String, val channel: String = "", val count: Int = 0)

/** `kind`: `needs_choice`, `video` or `playlist`. */
@Serializable
data class ImportPreview(val kind: String, val video: VideoPreview? = null, val playlist: PlaylistPreview? = null)

@Serializable
data class Job(
    val id: Long,
    val title: String,
    val status: String,
    val total: Int = 0,
    val done: Int = 0,
    val failed: Int = 0,
    val skipped: Int = 0,
    val unresolved: Int = 0,
    val playlistId: Long? = null,
    val createdAt: String = "",
    val private: Boolean = false,
) {
    val isActive: Boolean get() = status == "queued" || status == "running"
    val loading: Int get() = if (isActive) maxOf(0, total - done - failed - skipped) else 0
}

@Serializable
data class JobItem(
    val id: Long,
    val title: String,
    val status: String,
    /** Percent. */
    val progress: Double = 0.0,
    val errorCode: String? = null,
)

@Serializable
data class JobDetail(
    val id: Long,
    val title: String,
    val status: String,
    val total: Int = 0,
    val done: Int = 0,
    val failed: Int = 0,
    val unresolved: Int = 0,
    val playlistId: Long? = null,
    val items: List<JobItem> = emptyList(),
) {
    val isActive: Boolean get() = status == "queued" || status == "running"
}

// --- player ------------------------------------------------------------------------------------------------

@Serializable
enum class Repeat {
    @SerialName("off")
    OFF,

    @SerialName("all")
    ALL,

    @SerialName("one")
    ONE,
}

@Serializable
data class PlayerContext(val type: String? = null, val id: Long? = null) {
    companion object {
        /** The id is the one of the track it began with. */
        const val RADIO = "radio"
    }
}

@Serializable
data class Target(
    /** `client` or `output`. */
    val kind: String,
    val id: String,
    val deviceId: String? = null,
    val name: String = "",
    val type: String = "",
    val volume: Float? = null,
)

@Serializable
data class Device(
    val kind: String,
    val id: String,
    val deviceId: String? = null,
    val name: String = "",
    val type: String = "",
    val volume: Float? = null,
    val online: Boolean = false,
    val active: Boolean = false,
    /** Whether it can be a speaker of a party. */
    val party: Boolean = false,
)

@Serializable
data class PlayerSession(
    /** New at every start of the server. */
    val epoch: String,
    /** Which of two states of one epoch is newer. */
    val seq: Long,
    val revision: Long,
    val queueRevision: Long,
    val index: Int,
    val trackId: Long? = null,
    val context: PlayerContext = PlayerContext(),
    val shuffle: Boolean = false,
    /** Only together with [shuffle]. */
    val smartShuffle: Boolean = false,
    val repeat: Repeat = Repeat.OFF,
    val isPlaying: Boolean = false,
    val positionMs: Long = 0,
    val positionRevision: Long = 0,
    val durationMs: Long? = null,
    val active: Target? = null,
    /** The device that was asked to take over the music and has not answered yet. */
    val pending: Target? = null,
    val notice: String? = null,
    val noticeName: String? = null,
)

@Serializable
data class PlayerQueue(
    val queueRevision: Long,
    val queue: List<Long>,
    val originalQueue: List<Long>? = null,
    /** Positions of what the user queued. */
    val queued: List<Int> = emptyList(),
)

/** First event of every stream: the complete current state. */
@Serializable
data class SyncEvent(
    val epoch: String,
    val streamId: String,
    val player: PlayerSession,
    val versions: Map<String, Long> = emptyMap(),
    val party: PartyView? = null,
)

/** Answer to `POST /api/events/alive`. */
@Serializable
data class AliveAnswer(
    val epoch: String,
    val seq: Long,
    val versions: Map<String, Long> = emptyMap(),
    val partySeq: Long? = null,
)

@Serializable
data class ChangedEvent(val topic: String, val trackId: Long? = null, val liked: Boolean? = null)

// --- party -------------------------------------------------------------------------------------------------

@Serializable
data class PartyAddedBy(
    /** `user` or `guest`. */
    val kind: String,
    val id: Long,
    /** Missing for an anonymous guest. */
    val name: String? = null,
)

@Serializable
data class PartySpeaker(
    val kind: String,
    val id: String,
    /** Who switched it on. */
    val userId: Long = 0,
    val name: String = "",
    val type: String = "",
    val volume: Float? = null,
)

@Serializable
data class PartyGuest(val id: Long, val name: String? = null)

@Serializable
data class Party(
    val id: String,
    val host: UserRef,
    /** Last part of the address for guests; missing when the party is internal. */
    val link: String? = null,
    val members: List<UserRef> = emptyList(),
    val invited: List<UserRef> = emptyList(),
    val guests: List<PartyGuest> = emptyList(),
    val queueRevision: Long,
    val entryId: Long? = null,
    val nextEntryId: Long? = null,
    val isPlaying: Boolean = false,
    val positionMs: Long = 0,
    /** When position 0 of the track is heard, on the clock of `GET /api/time`; missing while paused. */
    val startAtMs: Double? = null,
    /** The same clock when this was sent. */
    val nowMs: Double = 0.0,
    val durationMs: Long? = null,
    /** The next entry begins this long before the end of the current one; above 0 the two fade. */
    val overlapMs: Double = 0.0,
    val shuffle: Boolean = false,
    val repeat: Repeat = Repeat.OFF,
    val crossfadeS: Int = 0,
    /** The speakers tick for matching them by ear, the music waits meanwhile. */
    val calibrationAtMs: Double? = null,
    val speakers: List<PartySpeaker> = emptyList(),
)

@Serializable
data class PartyInvitation(val partyId: String, val host: UserRef)

@Serializable
data class PartyView(
    val epoch: String,
    val seq: Long,
    val party: Party? = null,
    val invitations: List<PartyInvitation> = emptyList(),
    /** Only in the answer to a command. */
    val added: Int? = null,
)

@Serializable
data class PartyEntry(
    val id: Long,
    val track: Track,
    /** Missing: it came with the queue of the host. */
    val addedBy: PartyAddedBy? = null,
)

@Serializable
data class PartyQueue(val queueRevision: Long, val entries: List<PartyEntry> = emptyList())

@Serializable
data class ServerTime(val epoch: String, val nowMs: Double)

/** The answer as [T]; an answer that does not fit counts as an error of the server. */
fun <T> decode(serializer: KSerializer<T>, text: String): T = try {
    ApiJson.decodeFromString(serializer, text)
} catch (_: IllegalArgumentException) {
    throw ApiException(200, "unknown_error")
}

/** The newest version of this app that the server has. */
@Serializable
data class AndroidApp(val versionCode: Int, val versionName: String, val sizeBytes: Long)
