package app.homejam.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import app.homejam.Account
import app.homejam.R
import app.homejam.net.Album
import app.homejam.net.AlbumDetail
import app.homejam.net.ArtistDetail
import app.homejam.net.ArtistRef
import app.homejam.net.PlayerContext
import app.homejam.net.SimilarTracks
import app.homejam.net.Track
import app.homejam.offline.OfflineSource

fun LazyListScope.tracks(account: Account, tracks: List<Track>, context: PlayerContext, numbered: Boolean = false) =
    itemsIndexed(tracks, { index, track -> "$index-${track.id}" }) { index, track ->
        TrackRow(track, number = if (numbered) index + 1 else null) { account.sync.playContext(tracks, index, context) }
    }

@Composable
private fun ArtistLink(artist: ArtistRef, year: Int?) {
    val ui = LocalUi.current
    val text = listOfNotNull(artist.name, year?.toString()).joinToString(" · ")
    Label(text, Modifier.clip(Shapes.small).tap { ui.open(Route.Artist(artist.id)) }.padding(vertical = 2.dp), Type.second)
}

@Composable
fun LikedPage() = Loaded<List<Track>>("/api/likes", "likes", "library") { loaded ->
    val account = LocalAccount.current
    // What was taken back a moment ago is gone at once.
    val tracks = loaded.filter(account::isLiked)
    val context = PlayerContext("liked")
    val title = text(R.string.liked_songs)
    ListPage(title) {
        item("head") {
            ListHead(title, tracks, picture = {
                Box(it.ground(Role.HOVER, Shapes.card, 0.5f), Alignment.Center) { Glyph(Icons.HeartFilled, Role.TEXT, size = 52.dp) }
            }) {
                PlayButtons(tracks, context)
                DownloadButton(OfflineSource(OfflineSource.LIKED, title, tracks))
            }
        }
        if (tracks.isEmpty()) item("empty") { Notice(Icons.Heart, text(R.string.liked_empty), text(R.string.liked_empty_note)) }
        itemsIndexed(tracks, { _, track -> track.id }) { index, track ->
            TrackRow(track, Modifier.animateItem()) { account.sync.playContext(tracks, index, context) }
        }
    }
}

@Composable
fun AlbumPage(id: Long) = Loaded<AlbumDetail>("/api/albums/$id", "library", "likes") { album ->
    val account = LocalAccount.current
    val ui = LocalUi.current
    val context = PlayerContext("album", id)
    ListPage(album.title) {
        item("head") {
            ListHead(album.title, album.tracks, kind = text(R.string.album), second = { ArtistLink(album.artist, album.year) }, picture = {
                Cover(album.coverYoutubeId, it, large = true, shape = Shapes.card)
            }) {
                PlayButtons(album.tracks, context)
                DownloadButton(OfflineSource.of(album))
                IconButton(
                    if (album.favorite) Icons.HeartFilled else Icons.Heart,
                    text(if (album.favorite) R.string.album_unlike else R.string.album_like),
                    {
                        account.attempt {
                            account.api.send(if (album.favorite) "DELETE" else "PUT", "/api/albums/$id/favorite")
                            account.live.bump("library")
                        }
                    },
                    ground = Role.RAISED, enabled = account.connectivity.online, role = if (album.favorite) Role.ACCENT else Role.TEXT,
                )
                album.tracks.firstOrNull()?.let { track ->
                    IconButton(
                        Icons.Image, text(R.string.change_cover), { ui.changesCover = CoverChange(track, album.album) },
                        ground = Role.RAISED, enabled = account.connectivity.online,
                    )
                }
            }
        }
        tracks(account, album.tracks, context, numbered = true)
    }
}

@Composable
fun ArtistPage(id: Long) = Loaded<ArtistDetail>("/api/artists/$id", "library", "likes") { artist ->
    val account = LocalAccount.current
    val context = PlayerContext("artist", id)
    ListPage(artist.name) {
        item("head") {
            ListHead(artist.name, artist.tracks, kind = text(R.string.artist), picture = {
                Cover(artist.tracks.firstOrNull { track -> track.cover != null }, it, large = true, shape = Shapes.round)
            }) { PlayButtons(artist.tracks, context) }
        }
        albumRow(R.string.albums, artist.albums, false)
        albumRow(R.string.appears_on, artist.appearsOn, true)
        if (artist.albums.isNotEmpty() || artist.appearsOn.isNotEmpty()) item("tracks") { PartTitle(text(R.string.titles)) }
        tracks(account, artist.tracks, context)
    }
}

private fun LazyListScope.albumRow(title: Int, albums: List<Album>, foreign: Boolean) {
    if (albums.isEmpty()) return
    item("title-$title") { PartTitle(text(title)) }
    item("albums-$title") {
        LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            items(albums, Album::id) { AlbumTile(it, if (foreign) it.artist.name else it.year?.toString(), Modifier.width(148.dp)) }
        }
    }
}

/** Songs of the library that sound like one song. */
@Composable
fun SimilarPage(id: Long) = Loaded<SimilarTracks>("/api/tracks/$id/similar", "library", "likes") { similar ->
    val account = LocalAccount.current
    val track = rememberAnswer<Track>("/api/tracks/$id", "library").value
    val context = PlayerContext("tracks")
    ListPage(track?.title.orEmpty()) {
        if (track != null) {
            item("head") {
                ListHead(
                    track.title, similar.items, kind = text(R.string.similar_to), second = { ArtistLink(track.artist, null) },
                    picture = { Cover(track, it, large = true, shape = Shapes.card) },
                ) { PlayButtons(similar.items, context) }
            }
        }
        if (similar.items.isEmpty()) {
            item("empty") { Notice(Icons.AudioLines, text(if (similar.analyzed) R.string.similar_empty else R.string.similar_waiting)) }
        }
        tracks(account, similar.items, context)
    }
}
