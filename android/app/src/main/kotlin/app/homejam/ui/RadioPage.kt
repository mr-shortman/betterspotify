package app.homejam.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.homejam.R
import app.homejam.errorText
import app.homejam.net.PlayerContext
import app.homejam.net.Radio
import app.homejam.net.RadioEntry
import app.homejam.net.RadioRef
import app.homejam.net.Track
import app.homejam.player.PlayerRole
import java.io.IOException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** A radio: the song it began with, what plays, what is still loading, and what the user wants to keep. */
@Composable
fun RadioPage(id: Long) {
    // Until the server knows it, or knows that it began anew.
    if (LocalAccount.current.startsRadio == id) {
        Box(Modifier.fillMaxSize(), Alignment.Center) { Spinner() }
        return
    }
    Loaded<Radio>(Radio.path(id), "radio", "library", "likes") { RadioView(it) }
}

@Composable
private fun RadioView(radio: Radio) {
    val account = LocalAccount.current
    val player = account.player
    val seed = radio.seed
    val songs = radio.songs
    val context = PlayerContext(PlayerContext.RADIO, radio.seedTrackId)
    val active = player.role != PlayerRole.PARTY && player.context == context

    fun play(track: Track) {
        val position = if (active) player.queue.indexOfFirst { it.id == track.id } else -1
        if (position >= 0) return account.sync.jump(position)
        val (tracks, index) = radio.startAt(track)
        account.sync.playContext(tracks, index, context)
    }

    fun toggle() {
        if (active) return account.sync.toggle()
        val (tracks, index) = radio.goOn()
        if (tracks.isNotEmpty()) account.sync.playContext(tracks, index, context)
    }
    ListPage(radio.title) {
        item("head") {
            ListHead(
                radio.title, null, kind = text(R.string.radio), note = text(R.string.radio_note),
                second = { if (seed != null) ArtistLink(seed.artist) else Label(radio.artist, style = Type.second) },
                picture = {
                    if (seed != null) {
                        Cover(seed, it, large = true, shape = Shapes.card)
                    } else {
                        Box(it.ground(Role.HOVER, Shapes.card, 0.5f), Alignment.Center) { Glyph(Icons.Radio, Role.TEXT, size = 52.dp) }
                    }
                },
            ) {
                // A party plays no private songs, which the ones of a radio are.
                if (player.role != PlayerRole.PARTY) {
                    val plays = active && player.isPlaying
                    MainButton(
                        text(if (plays) R.string.pause else R.string.play), ::toggle,
                        icon = if (plays) Icons.PauseFilled else Icons.PlayFilled, enabled = songs.any { it.track != null && account.sync.isPlayable(it.track) },
                    )
                }
            }
        }
        if (radio.unkept != null) item("all") { AllSongs(radio, radio.unkept) }
        if (radio.hasMoods) item("moods") { Moods(radio) }
        noticeText(radio.notice)?.let { notice ->
            item("notice") {
                Label(
                    text(notice),
                    Modifier.padding(horizontal = 16.dp, vertical = 12.dp).fillMaxWidth().ground(Role.RAISED, Shapes.card).padding(16.dp),
                    Type.second,
                )
            }
        }
        if (radio.starting || radio.renewing) {
            item("starting") {
                Row(Modifier.padding(16.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                    Spinner(20.dp)
                    Label(text(R.string.radio_starting), role = Role.MUTED)
                }
            }
        }
        items(songs, RadioEntry::youtubeId) { entry ->
            EntryRow(entry, Modifier.animateItem()) { play(it) }
        }
        if (radio.unkept != null && !radio.starting) item("more") { MoreSongs(radio) }
    }
}

/** What counts for the whole radio: keeping its songs, making a playlist of them, and whether it stands among the playlists. */
@Composable
private fun AllSongs(radio: Radio, unkept: Int) {
    val account = LocalAccount.current
    val online = account.connectivity.online
    var keeping by remember { mutableStateOf<Job?>(null) }
    var hiding by remember { mutableStateOf<Job?>(null) }
    var makesPlaylist by remember { mutableStateOf(false) }
    FlowRow(
        Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (unkept > 0) {
            QuietButton(
                text(R.string.radio_keep_all), { if (keeping?.isActive != true) keeping = account.keepRadio(radio) },
                icon = Icons.BookmarkPlus, enabled = online,
            )
        }
        if (radio.entries.isNotEmpty()) {
            QuietButton(text(R.string.radio_playlist), { makesPlaylist = true }, icon = Icons.ListMusic, enabled = online)
        }
        if (account.me.showRadios) {
            QuietButton(
                text(if (radio.hidden) R.string.radio_show else R.string.radio_hide),
                { if (hiding?.isActive != true) hiding = account.hideRadio(radio.seedTrackId, !radio.hidden) },
                icon = if (radio.hidden) Icons.Eye else Icons.EyeOff, enabled = online,
            )
        }
    }
    if (makesPlaylist) RadioPlaylist(radio) { makesPlaylist = false }
}

/** What the songs sound like, compared with the first one. */
@Composable
private fun Moods(radio: Radio) {
    val account = LocalAccount.current
    // At once, without waiting for the server.
    var chosen by remember(radio.mood) { mutableStateOf(radio.mood) }
    Row(
        Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp),
        Arrangement.spacedBy(8.dp),
    ) {
        for (mood in Radio.MOODS) {
            Chip(text(moodText(mood)), mood == chosen, {
                if (mood != chosen && account.connectivity.online) {
                    chosen = mood
                    account.setRadioMood(radio, mood) { chosen = radio.mood }
                }
            })
        }
    }
}

private fun moodText(mood: String): Int = when (mood) {
    "sadder" -> R.string.radio_sadder
    "happier" -> R.string.radio_happier
    "calmer" -> R.string.radio_calmer
    "harder" -> R.string.radio_harder
    else -> R.string.radio_same
}

@Composable
private fun RadioPlaylist(radio: Radio, onClose: () -> Unit) {
    val account = LocalAccount.current
    val ui = LocalUi.current
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val suggested = text(R.string.radio_of, radio.title).take(100)
    var name by remember { mutableStateOf(suggested) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    FormSheet(
        text(R.string.radio_playlist), onClose,
        {
            busy = true
            scope.launch {
                try {
                    val made = account.makePlaylist(radio, name.trim())
                    onClose()
                    ui.open(Route.Playlist(made.id))
                } catch (e: IOException) {
                    error = context.errorText(e)
                } finally {
                    busy = false
                }
            }
        },
        busy, name.isNotBlank(), error, text(R.string.radio_playlist_do),
    ) {
        Label(text(R.string.radio_playlist_note), role = Role.MUTED)
        Field(name, { name = it }, text(R.string.name))
    }
}

/** Makes the radio longer, as often as the user likes. */
@Composable
private fun MoreSongs(radio: Radio) {
    val account = LocalAccount.current
    var songsBefore by remember { mutableStateOf<Int?>(null) }
    var asking by remember { mutableStateOf<Job?>(null) }
    Column(
        Modifier.fillMaxWidth().padding(16.dp), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally,
    ) {
        if (radio.extending) {
            Box(Modifier.heightIn(min = 46.dp), Alignment.Center) { Spinner() }
        } else {
            QuietButton(
                text(R.string.radio_more),
                {
                    if (asking?.isActive != true) {
                        songsBefore = radio.entries.size
                        asking = account.extendRadio(radio)
                    }
                },
                icon = Icons.Plus, enabled = account.connectivity.online,
            )
            // The notice at the top may be far away from the button.
            val notice = noticeText(radio.notice)
            if (notice != null && songsBefore == radio.entries.size) {
                Label(text(notice), style = Type.second, role = Role.MUTED, align = TextAlign.Center)
            }
        }
    }
}

private fun noticeText(notice: String?): Int? = when (notice) {
    "youtube_blocked" -> R.string.radio_youtube_blocked
    "youtube_unavailable" -> R.string.radio_youtube_unavailable
    "no_match" -> R.string.radio_no_match
    "no_songs" -> R.string.radio_no_songs
    else -> null
}

@Composable
private fun EntryRow(entry: RadioEntry, modifier: Modifier, play: (Track) -> Unit) {
    val account = LocalAccount.current
    val track = entry.track
    if (track == null) {
        ResultRow(
            entry.title, entry.artists.joinToString(", "), modifier, enabled = false,
            trailing = { if (entry.state == "loading") Box(Modifier.size(44.dp), Alignment.Center) { Spinner(18.dp) } },
        ) { Remote(entry.thumbnailUrl, it) }
        return
    }
    val borrowed = account.isBorrowed(track)
    TrackRow(
        track, modifier,
        mark = {
            if (entry.new && borrowed) {
                Label(text(R.string.radio_new), Modifier.ground(Role.HOVER, Shapes.round).padding(horizontal = 7.dp), Type.small, lines = 1)
            }
            if (entry.result == "skipped") Label(text(R.string.radio_skipped) + " ·", style = Type.second, role = Role.MUTED, lines = 1)
        },
        trailing = if (!entry.new) null else ({
            if (borrowed) {
                KeepButton(track)
            } else {
                Box(Modifier.size(44.dp), Alignment.Center) { Glyph(Icons.Check, Role.MUTED, size = 20.dp, label = text(R.string.radio_is_kept)) }
            }
        }),
    ) { play(track) }
}

/** Takes a song that a radio loaded into the library. */
@Composable
fun KeepButton(track: Track, large: Boolean = false) {
    val account = LocalAccount.current
    IconButton(
        Icons.BookmarkPlus, text(R.string.radio_keep), { account.keep(track) }, size = if (large) 46.dp else 44.dp,
        glyph = if (large) 26.dp else 20.dp, enabled = account.connectivity.online,
    )
}

/** In the head of the player: which radio plays, and the way to its page. */
@Composable
fun RadioLine() {
    val account = LocalAccount.current
    val ui = LocalUi.current
    val id = account.player.context.id ?: return
    val title = rememberAnswer<Radio>(Radio.path(id), "radio").value?.title
    val name = if (title != null) text(R.string.radio_of, title) else text(R.string.radio)
    Box(
        Modifier.fillMaxWidth().clip(Shapes.round).tap { ui.open(Route.Radio(id)) }.heightIn(min = 44.dp).padding(horizontal = 12.dp),
        Alignment.Center,
    ) { PlaceLine(name, Type.second, TextAlign.Center) }
}

/** A radio among the playlists. Swiped away it is hidden, until it is started again. */
@Composable
fun RadioRow(radio: RadioRef, onHide: () -> Unit, modifier: Modifier = Modifier) {
    val ui = LocalUi.current
    val hide = SwipeAction(Icons.EyeOff, text(R.string.radio_hide), dismisses = true, run = onHide)
    SwipeRow(hide, hide, modifier) {
        ResultRow(radio.seed.title, text(R.string.radio_by, radio.seed.artist.name), onClick = { ui.open(Route.Radio(radio.seedTrackId)) }) {
            Box(it) {
                Cover(radio.seed)
                // Tells it from a playlist.
                Box(
                    Modifier.align(Alignment.BottomEnd).offset(4.dp, 4.dp).size(20.dp).ground(Role.ACCENT, Shapes.round), Alignment.Center,
                ) { Glyph(Icons.Radio, Role.ON_ACCENT, size = 12.dp) }
            }
        }
    }
}
