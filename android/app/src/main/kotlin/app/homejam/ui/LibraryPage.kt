package app.homejam.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.unit.dp
import app.homejam.Account
import app.homejam.R
import app.homejam.net.Album
import app.homejam.net.ApiJson
import app.homejam.net.Artist
import app.homejam.net.Page
import app.homejam.net.PlayerContext
import app.homejam.net.Playlist
import app.homejam.net.RadioRef
import app.homejam.net.Track
import app.homejam.net.escaped
import app.homejam.net.get
import java.io.IOException
import java.text.Collator

private enum class Shelf(val label: Int) {
    PLAYLISTS(R.string.playlists), TRACKS(R.string.titles), ALBUMS(R.string.albums), ARTISTS(R.string.artists)
}

@Composable
fun LibraryPage() {
    var shelf by rememberSaveable { mutableStateOf(Shelf.PLAYLISTS) }
    val chips: LazyListScope.() -> Unit = {
        item("chips") {
            Row(
                Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 10.dp),
                Arrangement.spacedBy(8.dp),
            ) { for (item in Shelf.entries) Chip(text(item.label), item == shelf, { shelf = item }) }
        }
    }
    when (shelf) {
        Shelf.PLAYLISTS -> Playlists(chips)
        Shelf.TRACKS -> AllTracks(chips)
        Shelf.ALBUMS -> Albums(chips)
        Shelf.ARTISTS -> Artists(chips)
    }
}

private val PLAYLIST_SORTS = listOf(
    "updated" to R.string.sort_changed, "played" to R.string.sort_played, "created" to R.string.sort_created,
    "name" to R.string.sort_name,
)

/** Sorting is a view of this device. Equal ones keep the order of the server, those never heard come last. */
internal fun sortedPlaylists(lists: List<Playlist>, by: String): List<Playlist> = when (by) {
    // Dates of the server have one format, so they compare as text.
    "played" -> lists.sortedByDescending { it.lastPlayedAt.orEmpty() }
    "created" -> lists.sortedByDescending(Playlist::createdAt)
    "name" -> {
        val names = Collator.getInstance()
        lists.sortedWith { a, b -> names.compare(a.name, b.name) }
    }
    else -> lists
}

@Composable
private fun Playlists(chips: LazyListScope.() -> Unit) = Loaded<List<Playlist>>("/api/playlists?scope=library", "playlists", "library", "history") { lists ->
    val ui = LocalUi.current
    val account = LocalAccount.current
    val others = rememberAnswer<List<Playlist>>("/api/playlists?scope=discover", "playlists", "history").value.orEmpty()
    // They need the server, so there are none without a connection.
    val radios = if (account.me.showRadios && account.connectivity.online) {
        rememberAnswer<List<RadioRef>>(RadioRef.PATH, "radio", "library").value.orEmpty()
    } else {
        emptyList()
    }
    var hidden by remember(radios) { mutableStateOf(emptySet<Long>()) }
    var creates by remember { mutableStateOf(false) }
    var sort by remember { mutableStateOf(account.settings.sort("playlists") ?: "updated") }
    val sorted = remember(lists, sort) { sortedPlaylists(lists, sort) }
    val sortedOthers = remember(others, sort) { sortedPlaylists(others, sort) }
    TabPage(text(R.string.tab_library)) {
        chips()
        item("liked") {
            ResultRow(text(R.string.liked_songs), null, onClick = { ui.open(Route.Liked) }) {
                Box(it.hero(Shapes.small), Alignment.Center) { Glyph(Icons.HeartFilled, Role.TEXT) }
            }
        }
        items(radios.filter { it.seedTrackId !in hidden }, { "radio-${it.seedTrackId}" }) { radio ->
            val id = radio.seedTrackId
            RadioRow(radio, {
                hidden = hidden + id
                account.hideRadio(id, true) { hidden = hidden - id }
            }, Modifier.animateItem())
        }
        item("sort") {
            SortButton(PLAYLIST_SORTS, sort, Modifier.padding(horizontal = 8.dp)) {
                sort = it
                account.settings.setSort("playlists", it)
            }
        }
        items(sorted, { "list-${it.id}" }) { PlaylistRow(it, Modifier.animateItem()) }
        if (account.connectivity.online) {
            item("new") {
                ResultRow(text(R.string.new_playlist), null, onClick = { creates = true }) {
                    Box(it.ground(Role.RAISED, Shapes.small), Alignment.Center) { Glyph(Icons.Plus, Role.TEXT) }
                }
            }
        }
        if (others.isNotEmpty()) {
            item("others") { PartTitle(text(R.string.from_others)) }
            items(sortedOthers, { "other-${it.id}" }) { PlaylistRow(it, Modifier.animateItem()) }
        }
    }
    if (creates) PlaylistForm(null, { creates = false }) { ui.open(Route.Playlist(it.id)) }
}

@Composable
fun PlaylistRow(list: Playlist, modifier: Modifier = Modifier) {
    val ui = LocalUi.current
    val songs = plural(R.plurals.tracks, list.trackCount)
    val second = if (list.isOwner) songs else "${list.owner.username} · $songs"
    ResultRow(list.name, second, modifier, onClick = { ui.open(Route.Playlist(list.id)) }) { PlaylistCover(list, it) }
}

@Composable
private fun Artists(chips: LazyListScope.() -> Unit) = Loaded<List<Artist>>("/api/artists?sort=name", "library") { artists ->
    TabPage(text(R.string.tab_library)) {
        chips()
        items(artists, Artist::id) { ArtistRow(it) }
    }
}

@Composable
fun ArtistRow(artist: Artist) {
    val ui = LocalUi.current
    ResultRow(artist.name, plural(R.plurals.tracks, artist.trackCount), onClick = { ui.open(Route.Artist(artist.id)) }) {
        Box(it.hero(Shapes.round), Alignment.Center) { Label(artist.name.take(1).uppercase(), style = Type.section) }
    }
}

@Composable
private fun Albums(chips: LazyListScope.() -> Unit) = Loaded<List<Album>>("/api/albums?sort=title", "library", "likes") { albums ->
    val favorites = albums.filter(Album::favorite)
    val columns = maxOf(2, (LocalWindowInfo.current.containerDpSize.width / 190.dp).toInt())
    TabPage(text(R.string.tab_library)) {
        chips()
        if (favorites.isNotEmpty()) {
            albumGrid(favorites, columns, "favorite")
            item("all") { PartTitle(text(R.string.all_albums)) }
        }
        albumGrid(albums.filterNot(Album::favorite), columns, "album")
    }
}

/** Covers next to each other: two on a phone, more on a tablet. */
private fun LazyListScope.albumGrid(albums: List<Album>, columns: Int, key: String) {
    items(albums.chunked(columns), { row -> "$key-${row.first().id}" }) { row ->
        Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), Arrangement.spacedBy(16.dp)) {
            for (album in row) AlbumTile(album, album.artist.name, Modifier.weight(1f))
            repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
        }
    }
}

@Composable
fun AlbumTile(album: Album, second: String?, modifier: Modifier) {
    val ui = LocalUi.current
    Tile(album.title, second, modifier, onClick = { ui.open(Route.Album(album.id)) }) {
        Cover(album.coverYoutubeId, it, large = true, shape = Shapes.card)
    }
}

// --- all tracks -----------------------------------------------------------------------------------------------

/** All tracks of the server, page by page. */
private class TrackPages(private val account: Account) {
    var tracks by mutableStateOf(emptyList<Track>())
        private set
    var complete by mutableStateOf(false)
        private set
    var error by mutableStateOf<IOException?>(null)
        private set
    private var cursor: String? = null

    private suspend fun page(sort: String, cursor: String?, limit: Int): Page<Track> {
        val path = "/api/tracks?sort=$sort&limit=$limit" + if (cursor == null) "" else "&cursor=${escaped(cursor)}"
        if (!account.connectivity.online) account.offlineAnswer(path)?.let { return ApiJson.decodeFromString(it) }
        return account.api.get(path)
    }

    /** As many as were shown before, so that the list does not jump. */
    suspend fun reload(sort: String) {
        try {
            val page = page(sort, null, tracks.size.coerceIn(60, 200))
            tracks = page.items
            cursor = page.nextCursor
            complete = page.nextCursor == null
            error = null
        } catch (e: IOException) {
            error = e
        }
    }

    suspend fun more(sort: String) {
        val from = cursor ?: return
        try {
            val page = page(sort, from, 100)
            if (from != cursor) return
            val known = tracks.map(Track::id).toSet()
            tracks = tracks + page.items.filter { it.id !in known }
            cursor = page.nextCursor
            complete = page.nextCursor == null
        } catch (e: IOException) {
            error = e
        }
    }
}

@Composable
private fun AllTracks(chips: LazyListScope.() -> Unit) {
    val account = LocalAccount.current
    val pages = remember(account) { TrackPages(account) }
    var sort by remember { mutableStateOf(account.settings.sort("tracks") ?: "added_at") }
    LaunchedEffect(sort, account.live.count(listOf("library")), account.connectivity.online) { pages.reload(sort) }
    val list = rememberLazyListState()
    TabPage(text(R.string.tab_library), list) {
        chips()
        item("sort") {
            SortButton(
                listOf("added_at" to R.string.sort_added, "title" to R.string.sort_title, "artist" to R.string.sort_artist), sort,
                Modifier.padding(horizontal = 8.dp),
            ) {
                sort = it
                account.settings.setSort("tracks", it)
            }
        }
        itemsIndexed(pages.tracks, { _, track -> track.id }) { index, track ->
            TrackRow(track) { account.sync.playContext(pages.tracks, index, PlayerContext("tracks")) }
        }
        item("more") {
            LaunchedEffect(pages.tracks.size) { pages.more(sort) }
            if (!pages.complete && pages.error == null) Box(Modifier.fillMaxWidth().padding(24.dp), Alignment.Center) { Spinner() }
        }
    }
}

/** Shows how a list is sorted and changes it. */
@Composable
fun SortButton(options: List<Pair<String, Int>>, chosen: String, modifier: Modifier = Modifier, onChoose: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box(modifier) {
        Row(
            Modifier.clip(Shapes.round).tap { open = true }.padding(horizontal = 12.dp, vertical = 10.dp),
            Arrangement.spacedBy(8.dp),
            Alignment.CenterVertically,
        ) {
            Glyph(Icons.ArrowUpDown, Role.MUTED, size = 17.dp)
            Label(text(options.firstOrNull { it.first == chosen }?.second ?: options.first().second), style = Type.second, role = Role.MUTED)
        }
        DropdownMenu(open, { open = false }, shape = Shapes.card) {
            for ((value, label) in options) {
                DropdownMenuItem(
                    { Label(text(label)) },
                    {
                        open = false
                        onChoose(value)
                    },
                    trailingIcon = { if (value == chosen) Glyph(Icons.Check, Role.ACCENT, size = 18.dp) else Spacer(Modifier.size(18.dp)) },
                )
            }
        }
    }
}
