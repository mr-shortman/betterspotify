package app.homejam.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import app.homejam.Account
import app.homejam.R
import app.homejam.errorText
import app.homejam.net.ImportPreview
import app.homejam.net.PlayerContext
import app.homejam.net.SearchResult
import app.homejam.net.SoundSearchResult
import app.homejam.net.SoundcloudTrack
import app.homejam.net.YoutubeVideo
import app.homejam.net.YtMusicSearchResult
import app.homejam.net.YtMusicTrack
import app.homejam.net.escaped
import app.homejam.net.get
import app.homejam.net.request
import app.homejam.net.youtubeUrl
import java.io.IOException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.filter
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The first link of a service that can be imported, as other apps share it, without the punctuation of the sentence around it. */
fun extractLink(text: String): String? = MUSIC_LINK.find(text)?.value?.trimEnd('.', ',', ')', '!', '“', '”', '"', '\'')

private val MUSIC_LINK = Regex(
    """https?://(?:[\w-]+\.)*(?:youtube\.com|youtu\.be|youtube-nocookie\.com|spotify\.com|spotify\.link|soundcloud\.com)/\S*""" +
        """|\bspotify:(?:playlist|artist|album|track):\w+""",
    RegexOption.IGNORE_CASE,
)

/** The page of the app for a link to an artist or album on YouTube Music. */
private fun musicRoute(link: String): Route? {
    val match = MUSIC_PAGE.find(link) ?: return null
    val (channel, browsed, album) = match.destructured
    return if (album.isNotEmpty()) Route.MusicAlbum(album) else Route.MusicArtist(channel.ifEmpty { browsed })
}

private val MUSIC_PAGE = Regex("""^https?://music\.youtube\.com/(?:channel/(UC[\w-]{22})|browse/(?:(UC[\w-]{22})|(MPREb_[\w-]+)))""")

private enum class Filter(val label: Int) {
    ALL(R.string.all), TRACKS(R.string.titles), ALBUMS(R.string.albums), ARTISTS(R.string.artists), PLAYLISTS(R.string.playlists)
}

/** One field for the library, YouTube Music and links; and a second way that searches by the sound. */
@Composable
fun SearchPage(given: String?) {
    val account = LocalAccount.current
    var text by rememberSaveable { mutableStateOf(given.orEmpty()) }
    var bySound by rememberSaveable { mutableStateOf(false) }
    val query = text.trim()
    val link = extractLink(query)
    val list = rememberLazyListState()
    val focus = LocalFocusManager.current
    val field = remember { FocusRequester() }
    val taps = LocalTabTaps.current
    val first = remember { taps }
    // The second tap on the tab means: search for something else.
    LaunchedEffect(taps) { if (taps != first) field.requestFocus() }
    // Whoever scrolls wants to see the results and not the keyboard.
    LaunchedEffect(list) { snapshotFlow { list.isScrollInProgress }.filter { it }.collect { focus.clearFocus() } }

    val insets = LocalInsets.current
    Column(Modifier.fillMaxSize().padding(top = insets.top).imePadding()) {
        Column(Modifier.padding(horizontal = 16.dp).padding(top = 10.dp, bottom = 8.dp), Arrangement.spacedBy(10.dp)) {
            Field(
                text, { text = it }, text(if (bySound) R.string.search_sound_hint else R.string.search_hint), Modifier.focusRequester(field),
                Icons.Search, shape = Shapes.round,
                keyboard = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Text, imeAction = ImeAction.Search),
                onDone = { focus.clearFocus() },
            ) { if (text.isNotEmpty()) IconButton(Icons.X, text(R.string.clear), { text = "" }, glyph = 20.dp) }
            if (link == null) {
                Row(Modifier, Arrangement.spacedBy(8.dp)) {
                    Chip(text(R.string.search_by_name), !bySound, { bySound = false })
                    Chip(text(R.string.search_by_sound), bySound, { bySound = true })
                }
            }
        }
        when {
            link != null -> LinkImport(link)
            bySound -> SoundSearch(query, list) { text = it }
            query.isEmpty() -> SearchStart(account) { text = it }
            else -> Results(query, list)
        }
    }
}

@Composable
private fun SearchStart(account: Account, onChoose: (String) -> Unit) {
    var recent by remember { mutableStateOf(account.settings.recentSearches) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = LocalInsets.current.bottom)) {
        if (recent.isNotEmpty()) {
            item {
                PartTitle(text(R.string.recent_searches)) {
                    Label(
                        text(R.string.clear),
                        Modifier.tap {
                            recent = emptyList()
                            account.settings.recentSearches = recent
                        }.padding(10.dp),
                        Type.second, Role.MUTED,
                    )
                }
            }
            items(recent) { entry -> MenuItem(Icons.History, entry, { onChoose(entry) }) }
        }
        item { Notice(Icons.Link2, text(R.string.links_title), text(R.string.links_text)) }
    }
}

@Composable
private fun <T> rememberSearch(key: Any, pause: Long, load: suspend () -> T): Pair<T?, IOException?> {
    val account = LocalAccount.current
    // The last result stays while the next one loads.
    var result by remember { mutableStateOf<T?>(null) }
    var error by remember { mutableStateOf<IOException?>(null) }
    LaunchedEffect(key, account.connectivity.online) {
        delay(pause)
        try {
            result = load()
            error = null
        } catch (e: IOException) {
            error = e
        }
    }
    return result to error
}

@Composable
private fun Results(query: String, list: androidx.compose.foundation.lazy.LazyListState) {
    val account = LocalAccount.current
    val online = account.connectivity.online
    var filter by rememberSaveable { mutableStateOf(Filter.ALL) }
    var source by remember { mutableStateOf(account.settings.searchSource) }
    val changes = account.live.count(listOf("library", "likes", "playlists"))
    val (library, trouble) = rememberSearch(query to changes, 200) {
        account.fetch<SearchResult>("/api/search?q=${escaped(query)}") ?: SearchResult()
    }
    // The others only find songs: albums and artists always come from YouTube Music.
    val asked = if (filter in setOf(Filter.ALL, Filter.TRACKS)) source else "ytmusic"
    // This one leaves the server, so it waits a little longer for the user to finish.
    val music = rememberSearch(Triple(query, asked, online), 600) {
        if (!online || asked != "ytmusic") null else account.api.get<YtMusicSearchResult>("/api/ytmusic/search?q=${escaped(query.take(200))}")
    }
    val youtube = rememberSearch(Triple(query, asked, online), 600) {
        if (!online || asked != "youtube") null else account.api.get<List<YoutubeVideo>>("/api/youtube/search?q=${escaped(query.take(200))}")
    }
    val soundcloud = rememberSearch(Triple(query, asked, online), 600) {
        if (!online || asked != "soundcloud") null
        else account.api.get<List<SoundcloudTrack>>("/api/soundcloud/search?q=${escaped(query.take(200))}")
    }
    LaunchedEffect(query) {
        delay(1500)
        account.settings.recentSearches = (listOf(query) + account.settings.recentSearches.filter { it != query }).take(12)
    }
    val all = filter == Filter.ALL
    fun shows(kind: Filter) = all || filter == kind
    LazyColumn(Modifier.fillMaxSize(), list, PaddingValues(bottom = LocalInsets.current.bottom)) {
        item("filter") {
            Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), Arrangement.spacedBy(8.dp)) {
                for (item in Filter.entries) Chip(text(item.label), item == filter, { filter = item })
            }
        }
        item("library") { PartTitle(text(if (online) R.string.in_library else R.string.on_device)) }
        if (library == null) {
            item("busy") { if (trouble == null) Waiting() else Trouble(trouble) }
        } else {
            val songs = if (shows(Filter.TRACKS)) library.tracks.take(if (all) 6 else 20) else emptyList()
            val artists = if (shows(Filter.ARTISTS)) library.artists.take(if (all) 3 else 20) else emptyList()
            val albums = if (shows(Filter.ALBUMS)) library.albums.take(if (all) 3 else 20) else emptyList()
            val lists = if (shows(Filter.PLAYLISTS)) library.playlists.take(if (all) 3 else 20) else emptyList()
            if (songs.size + artists.size + albums.size + lists.size == 0) {
                item("nothing") { Label(text(R.string.nothing_found), Modifier.padding(horizontal = 16.dp), role = Role.MUTED) }
            }
            itemsIndexed(songs, { _, track -> "track-${track.id}" }) { index, track ->
                TrackRow(track) { account.sync.playContext(songs, index, PlayerContext("search")) }
            }
            items(artists, { "artist-${it.id}" }) { ArtistRow(it) }
            items(albums, { "album-${it.id}" }) { album ->
                val ui = LocalUi.current
                ResultRow(album.title, "${text(R.string.album)} · ${album.artist.name}", onClick = { ui.open(Route.Album(album.id)) }) {
                    Cover(album.coverYoutubeId, it)
                }
            }
            items(lists, { "list-${it.id}" }) { PlaylistRow(it) }
        }
        if (filter == Filter.PLAYLISTS) return@LazyColumn
        if (!online) {
            item("offline") { Label(text(R.string.online_only), Modifier.padding(16.dp), Type.second, Role.MUTED) }
            return@LazyColumn
        }
        item("online") {
            val title = when (asked) {
                "youtube" -> R.string.on_youtube
                "soundcloud" -> R.string.on_soundcloud
                else -> R.string.on_ytmusic
            }
            PartTitle(text(title)) {
                val private = account.importsPrivate ?: account.me.importPrivate
                IconButton(
                    Icons.Lock, text(R.string.import_private), { account.importsPrivate = !private }, active = private, glyph = 18.dp, size = 40.dp,
                )
            }
        }
        if (shows(Filter.TRACKS)) {
            item("source") {
                Row(
                    Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 6.dp),
                    Arrangement.spacedBy(8.dp),
                ) {
                    for ((value, label) in listOf("ytmusic" to "YouTube Music", "youtube" to "YouTube", "soundcloud" to "SoundCloud")) {
                        Chip(label, source == value, {
                            source = value
                            account.settings.searchSource = value
                        })
                    }
                }
            }
        }
        when (asked) {
            "youtube" -> videoResults(youtube.first, youtube.second)
            "soundcloud" -> soundcloudResults(soundcloud.first, soundcloud.second)
            else -> musicResults(music.first, music.second, filter)
        }
    }
}

@Composable
private fun Waiting() = Box(Modifier.fillMaxWidth().padding(24.dp), Alignment.Center) { Spinner() }

@Composable
private fun Trouble(error: IOException) =
    Label(LocalContext.current.errorText(error), Modifier.padding(horizontal = 16.dp, vertical = 8.dp), Type.second, Role.DANGER)

private fun LazyListScope.videoResults(videos: List<YoutubeVideo>?, error: IOException?) {
    if (error != null) return item("youtube-error") { Trouble(error) }
    if (videos == null) return item("youtube-busy") { Waiting() }
    if (videos.isEmpty()) return item("youtube-empty") { Label(text(R.string.nothing_found), Modifier.padding(16.dp), role = Role.MUTED) }
    items(videos, { "video-${it.youtubeId}" }) { video ->
        val ui = LocalUi.current
        ImportRow(
            video.title, video.channel, video.thumbnailUrl, video.durationS, youtubeUrl(video.youtubeId), video.existingTrackId,
        ) { ui.browse(youtubeUrl(video.youtubeId)) }
    }
}

private fun LazyListScope.soundcloudResults(songs: List<SoundcloudTrack>?, error: IOException?) {
    if (error != null) return item("soundcloud-error") { Trouble(error) }
    if (songs == null) return item("soundcloud-busy") { Waiting() }
    if (songs.isEmpty()) item("soundcloud-empty") { Label(text(R.string.nothing_found), Modifier.padding(16.dp), role = Role.MUTED) }
    items(songs, { "soundcloud-${it.url}" }) { song ->
        val ui = LocalUi.current
        ImportRow(song.title, song.channel, song.thumbnailUrl, song.durationS, song.url, song.existingTrackId) { ui.browse(song.url) }
    }
    item("soundcloud-note") { Label(text(R.string.soundcloud_protected), Modifier.padding(16.dp), Type.second, Role.MUTED) }
}

private fun LazyListScope.musicResults(result: YtMusicSearchResult?, error: IOException?, filter: Filter) {
    if (error != null) return item("music-error") { Trouble(error) }
    if (result == null) return item("music-busy") { Waiting() }
    if (result.isEmpty) return item("music-empty") { Label(text(R.string.nothing_found), Modifier.padding(16.dp), role = Role.MUTED) }
    val all = filter == Filter.ALL
    if (all || filter == Filter.TRACKS) {
        itemsIndexed(result.songs.take(if (all) 8 else 40), { index, _ -> "song-$index" }) { _, song -> MusicTrackRow(song) }
    }
    if (all || filter == Filter.ALBUMS) {
        items(result.albums.take(if (all) 6 else 40), { "release-${it.browseId}" }) { album ->
            val ui = LocalUi.current
            ResultRow(album.title, (listOf(kindName(album.kind)) + album.artists).joinToString(" · "), onClick = { ui.open(Route.MusicAlbum(album.browseId)) }) {
                Remote(album.thumbnailUrl, it)
            }
        }
    }
    if (all || filter == Filter.ARTISTS) {
        items(result.artists.take(if (all) 3 else 40), { "channel-${it.channelId}" }) { artist ->
            val ui = LocalUi.current
            ResultRow(artist.name, text(R.string.artist), onClick = { ui.open(Route.MusicArtist(artist.channelId)) }) {
                Remote(artist.thumbnailUrl, it, Shapes.round, Icons.User)
            }
        }
    }
}

/** A song that is not in the library yet, with a button that imports it; swiping to the right does the same. */
@Composable
fun MusicTrackRow(song: YtMusicTrack, number: Int? = null) = ImportRow(
    song.title, song.artists.joinToString(", "), song.thumbnailUrl, song.durationS, song.youtubeId?.let(::youtubeUrl), song.existingTrackId,
    number = number,
)

@Composable
private fun ImportRow(
    title: String,
    second: String,
    picture: String?,
    seconds: Int?,
    /** What the server imports it from. */
    link: String?,
    trackId: Long?,
    number: Int? = null,
    onOpen: (() -> Unit)? = null,
) {
    val account = LocalAccount.current
    var requested by remember(link) { mutableStateOf(false) }
    val done = trackId != null || requested
    fun import() {
        if (link == null || done) return
        requested = true
        account.importLink(link, "video", title) { requested = false }
    }
    val action = SwipeAction(Icons.ArrowDownToLine, text(R.string.import_it), run = ::import).takeIf { link != null && !done }
    SwipeRow(action, null) {
        ResultRow(title, second, enabled = link != null, onClick = onOpen, trailing = {
            if (seconds != null) Label(duration(seconds * 1000L), style = Type.second.tabular, role = Role.MUTED)
            if (done) {
                Box(Modifier.size(46.dp), Alignment.Center) { Glyph(Icons.Check, Role.ACCENT, label = text(R.string.in_library)) }
            } else if (link != null) {
                IconButton(Icons.Plus, text(R.string.import_it), ::import)
            }
        }) {
            if (number == null) Remote(picture, it) else {
                Box(it, Alignment.Center) { Label("$number", style = Type.second.tabular, role = Role.MUTED) }
            }
        }
    }
}

// --- by sound -------------------------------------------------------------------------------------------------

@Composable
private fun SoundSearch(query: String, list: androidx.compose.foundation.lazy.LazyListState, onChoose: (String) -> Unit) {
    val account = LocalAccount.current
    if (query.length < 3) {
        Column(Modifier.padding(16.dp), Arrangement.spacedBy(16.dp)) {
            Label(text(R.string.sound_intro), role = Role.MUTED)
            Heading(text(R.string.examples))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                for (id in listOf(R.string.sound_1, R.string.sound_2, R.string.sound_3, R.string.sound_4)) {
                    val example = text(id)
                    Chip(example, false, { onChoose(example) })
                }
            }
        }
        return
    }
    if (!account.connectivity.online) {
        Label(text(R.string.sound_online), Modifier.padding(16.dp), role = Role.MUTED)
        return
    }
    // Every search computes on the server, so it starts when the sentence is probably finished.
    val (result, error) = rememberSearch(query, 700) {
        account.api.get<SoundSearchResult>("/api/search/sound?limit=50&q=${escaped(query.take(300))}")
    }
    LazyColumn(Modifier.fillMaxSize(), list, PaddingValues(bottom = LocalInsets.current.bottom)) {
        if (error != null) {
            item { Trouble(error) }
        } else if (result == null) {
            item { Waiting() }
        } else {
            val note = when (result.status) {
                "not_analyzed" -> R.string.sound_not_analyzed
                "not_ready" -> R.string.sound_not_ready
                "off" -> R.string.sound_off
                else -> if (result.tracks.isEmpty()) R.string.nothing_found else null
            }
            if (note != null) item { Label(text(note), Modifier.padding(16.dp), role = Role.MUTED) }
            tracks(account, result.tracks, PlayerContext("search"))
        }
    }
}

// --- links ----------------------------------------------------------------------------------------------------

/** What a pasted or shared link leads to. */
@Composable
private fun LinkImport(link: String) {
    val account = LocalAccount.current
    val ui = LocalUi.current
    val context = LocalContext.current
    val spotify = "spotify" in link.lowercase()
    val route = musicRoute(link)
    var preview by remember(link) { mutableStateOf<ImportPreview?>(null) }
    var error by remember(link) { mutableStateOf<String?>(null) }
    var done by remember(link) { mutableStateOf(false) }
    LaunchedEffect(link, account.connectivity.online) {
        if (spotify || route != null) return@LaunchedEffect
        error = null
        try {
            preview = account.api.request("POST", "/api/import/preview", buildJsonObject { put("url", link) })
        } catch (e: IOException) {
            error = context.errorText(e)
        }
    }
    fun import(mode: String, title: String) {
        done = true
        account.importLink(link, mode, title) { done = false }
    }
    Column(Modifier.padding(16.dp).fillMaxWidth().ground(Role.SURFACE, Shapes.large).padding(16.dp), Arrangement.spacedBy(14.dp)) {
        val video = preview?.video
        val list = preview?.playlist
        when {
            route != null -> {
                Label(text(R.string.link_music), style = Type.title)
                MainButton(text(R.string.open), { ui.open(route) })
            }
            spotify -> {
                Heading("Spotify")
                Label(text(R.string.link_spotify), role = Role.MUTED)
                MainButton(text(R.string.import_it), {
                    done = true
                    account.attempt(undo = { done = false }) {
                        account.api.send("POST", "/api/spotify-imports", buildJsonObject { put("url", link) })
                        account.say(R.string.link_spotify_started)
                    }
                }, enabled = !done)
                if (done) QuietButton(text(R.string.open_web_app), { ui.browse("${account.settings.server}/import") }, icon = Icons.Globe)
            }
            error != null -> Label(error.orEmpty(), role = Role.DANGER)
            video != null -> {
                ResultRow(video.title, listOfNotNull(video.artist, video.durationS?.let { duration(it * 1000L) }).joinToString(" · ")) {
                    Remote(video.thumbnailUrl, it)
                }
                if (video.existingTrackId != null) {
                    Label(text(R.string.in_library_already), role = Role.MUTED)
                } else {
                    PrivateSwitch()
                    MainButton(text(R.string.import_it), { import("video", video.title) }, icon = Icons.ArrowDownToLine, enabled = !done)
                }
            }
            list != null -> {
                ResultRow(list.title, "${list.channel} · ${plural(R.plurals.tracks, list.count)}") { Remote(null, it, icon = Icons.ListMusic) }
                PrivateSwitch()
                MainButton(text(R.string.import_it), { import("playlist", list.title) }, icon = Icons.ArrowDownToLine, enabled = !done)
            }
            preview?.kind == "needs_choice" -> {
                Label(text(R.string.link_choice), style = Type.title)
                PrivateSwitch()
                Row(Modifier, Arrangement.spacedBy(10.dp)) {
                    QuietButton(text(R.string.link_video), { import("video", link) }, enabled = !done)
                    QuietButton(text(R.string.link_playlist), { import("playlist", link) }, enabled = !done)
                }
            }
            else -> Waiting()
        }
    }
}

/** Next to every import button: whether only the user gets the songs. All of these switches are the same one. */
@Composable
fun PrivateSwitch() {
    val account = LocalAccount.current
    SwitchRow(
        text(R.string.import_private), account.importsPrivate ?: account.me.importPrivate, { account.importsPrivate = it },
        note = text(R.string.import_private_note),
    )
}
