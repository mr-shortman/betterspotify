package app.homejam.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import app.homejam.App
import app.homejam.R
import app.homejam.net.HomeData
import app.homejam.net.PlayerContext
import app.homejam.net.Playlist
import app.homejam.net.RecentArtist
import app.homejam.net.RecentItem
import app.homejam.net.SimilarRow
import app.homejam.net.Track
import java.time.LocalTime

@Composable
fun HomePage() = Loaded<HomeData>("/api/home", "library", "playlists", "history", "likes") { home ->
    val account = LocalAccount.current
    val ui = LocalUi.current
    val greeting = when (LocalTime.now().hour) {
        in 5..10 -> R.string.good_morning
        in 11..17 -> R.string.good_day
        else -> R.string.good_evening
    }
    val update = (LocalContext.current.applicationContext as App).update
    val offer = update.offer?.takeIf { it.versionCode != account.settings.updateHidden }
    TabPage(text(greeting)) {
        if (offer != null) {
            item("update") {
                Column(
                    Modifier.padding(start = 16.dp, end = 16.dp, bottom = 16.dp).fillMaxWidth()
                        .ground(Role.SURFACE, Shapes.large).padding(16.dp),
                ) {
                    UpdateOffer(update, offer) { account.settings.hideUpdate(offer.versionCode) }
                }
            }
        }
        if (home.isEmpty) {
            item {
                if (account.connectivity.online) {
                    Notice(Icons.Music, text(R.string.home_empty), text(R.string.home_empty_note)) {
                        MainButton(text(R.string.find_music), { ui.open(Route.Search()) }, icon = Icons.Search)
                    }
                } else {
                    Notice(Icons.WifiOff, text(R.string.offline_empty), text(R.string.offline_empty_note))
                }
            }
            return@TabPage
        }
        if (home.recentArtists.isNotEmpty()) item("artists") { RecentArtists(home.recentArtists) }
        item("shortcuts") { Shortcuts(home.playlists) }
        if (home.recent.isNotEmpty()) {
            shelf("recent", { text(R.string.recently_played) }, home.recent, RecentItem::key) { _, item -> RecentTile(item) }
        }
        songs("added", { text(R.string.recently_added) }, home.recentlyAdded)

        // What suits the user: the second half of the page.
        val radioSongs = home.radioSongs.filter(account::canStartRadio)
        val rows = listOf(home.similar, home.albums, home.unheard, radioSongs, home.rediscover)
        if (rows.all { it.isEmpty() }) return@TabPage
        item("for-you") {
            Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 40.dp)) {
                Heading(text(R.string.for_you), style = Type.page)
                Label(text(R.string.for_you_note), Modifier.padding(top = 2.dp), Type.second, Role.MUTED)
            }
        }
        val similar = { row: SimilarRow ->
            songs("similar-${row.seed.id}", { text(R.string.because_you_heard, row.seed.title) }, row.tracks)
        }
        home.similar.firstOrNull()?.let(similar)
        shelf("albums", { text(R.string.albums_for_today) }, home.albums, { "${it.id}" }) { _, album ->
            AlbumTile(album, album.artist.name, Modifier.width(TILE_WIDTH))
        }
        if (home.unheard.isNotEmpty()) {
            item("unheard") { PartTitle(text(R.string.unheard)) }
            itemsIndexed(home.unheard.take(UNHEARD_ROWS), { _, track -> "unheard-${track.id}" }) { index, track ->
                TrackRow(track) { account.sync.playContext(home.unheard, index, PlayerContext("tracks")) }
            }
        }
        home.similar.drop(1).forEach(similar)
        shelf("radio", { text(R.string.start_radio) }, radioSongs, { "${it.id}" }) { _, track ->
            RadioTile(track) {
                account.startRadio(track)
                ui.open(Route.Radio(track.id))
            }
        }
        songs("rediscover", { text(R.string.rediscover) }, home.rediscover)
    }
}

private val TILE_WIDTH = 148.dp
private const val UNHEARD_ROWS = 8

/** Tiles next to each other below a title. */
private fun <T> LazyListScope.shelf(
    name: String,
    title: @Composable () -> String,
    values: List<T>,
    key: (T) -> String,
    tile: @Composable (Int, T) -> Unit,
) {
    if (values.isEmpty()) return
    item("$name-title") { PartTitle(title()) }
    item(name) {
        LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            itemsIndexed(values, { _, value -> key(value) }) { index, value -> tile(index, value) }
        }
    }
}

private fun LazyListScope.songs(name: String, title: @Composable () -> String, tracks: List<Track>) =
    shelf(name, title, tracks, { "${it.id}" }) { index, track -> SongTile(track, tracks, index) }

@Composable
private fun SongTile(track: Track, tracks: List<Track>, index: Int) {
    val account = LocalAccount.current
    val ui = LocalUi.current
    Tile(
        track.title, track.artist.name, Modifier.width(TILE_WIDTH).alpha(if (track.isReady) 1f else 0.45f),
        private = track.private,
        onLongClick = { ui.menu = TrackMenu(track) },
        onClick = { if (track.isReady) account.sync.playContext(tracks, index, PlayerContext("tracks")) },
    ) { Cover(track, it, large = true, shape = Shapes.card) }
}

@Composable
private fun RecentTile(item: RecentItem) {
    val ui = LocalUi.current
    val list = item.playlist
    val radio = item.radio
    when {
        list != null ->
            Tile(
                list.name, plural(R.plurals.tracks, list.trackCount), Modifier.width(TILE_WIDTH),
                onClick = { ui.open(Route.Playlist(list.id)) },
            ) { PlaylistCover(list, it, large = true, shape = Shapes.card) }
        item.album != null -> AlbumTile(item.album, item.album.artist.name, Modifier.width(TILE_WIDTH))
        radio != null -> RadioTile(radio.seed) { ui.open(Route.Radio(radio.seedTrackId)) }
        item.track != null -> SongTile(item.track, listOf(item.track), 0)
        item.type == RecentItem.LIKED ->
            Tile(text(R.string.liked_songs), null, Modifier.width(TILE_WIDTH), onClick = { ui.open(Route.Liked) }) {
                Box(it.aspectRatio(1f).hero(Shapes.card), Alignment.Center) { Glyph(Icons.HeartFilled, Role.TEXT, size = 48.dp) }
            }
    }
}

/** The song a radio begins with; the mark tells it from the song itself. */
@Composable
private fun RadioTile(seed: Track, onClick: () -> Unit) =
    Tile(seed.title, text(R.string.radio_by, seed.artist.name), Modifier.width(TILE_WIDTH), onClick = onClick) {
        Box(it) {
            Cover(seed, Modifier.fillMaxWidth(), large = true, shape = Shapes.card)
            Box(Modifier.padding(8.dp).size(34.dp).ground(Role.ACCENT, Shapes.round), Alignment.Center) {
                Glyph(Icons.Radio, Role.ON_ACCENT, size = 19.dp)
            }
        }
    }

@Composable
private fun RecentArtists(artists: List<RecentArtist>) {
    val ui = LocalUi.current
    val label = text(R.string.recent_artists)
    LazyRow(
        Modifier.padding(bottom = 12.dp).semantics { contentDescription = label },
        contentPadding = PaddingValues(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        items(artists, RecentArtist::id) { artist ->
            Row(
                Modifier.clip(Shapes.round).ground(Role.RAISED).tap { ui.open(Route.Artist(artist.id)) }
                    .height(44.dp).padding(start = 6.dp, end = 16.dp),
                Arrangement.spacedBy(8.dp),
                Alignment.CenterVertically,
            ) {
                Cover(artist.coverId, Modifier.size(32.dp), shape = Shapes.round)
                Label(artist.name, style = Type.second.copy(fontWeight = FontWeight.Medium), lines = 1)
            }
        }
    }
}

/** The way to the liked songs and the playlists that were changed last. */
@Composable
private fun Shortcuts(lists: List<Playlist>) {
    val ui = LocalUi.current
    Column(Modifier.padding(horizontal = 16.dp), Arrangement.spacedBy(8.dp)) {
        for (row in (listOf(null) + lists.take(5)).chunked(2)) {
            Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
                for (list in row) {
                    Row(
                        Modifier.weight(1f).height(56.dp).clip(Shapes.card).ground(Role.RAISED)
                            .tap { ui.open(if (list == null) Route.Liked else Route.Playlist(list.id)) },
                        Arrangement.spacedBy(10.dp),
                        Alignment.CenterVertically,
                    ) {
                        if (list == null) {
                            Box(Modifier.size(56.dp).hero(RectangleShape), Alignment.Center) { Glyph(Icons.HeartFilled, Role.TEXT) }
                        } else {
                            PlaylistCover(list, Modifier.size(56.dp), shape = RectangleShape)
                        }
                        Label(
                            list?.name ?: text(R.string.liked_songs), Modifier.weight(1f).padding(end = 8.dp),
                            Type.second.copy(fontWeight = FontWeight.Medium), lines = 2,
                        )
                    }
                }
                if (row.size == 1) Spacer(Modifier.weight(1f))
            }
        }
    }
}
