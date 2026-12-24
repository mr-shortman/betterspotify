package app.homejam.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.homejam.R
import app.homejam.net.LastRadio
import app.homejam.net.PlayerContext
import app.homejam.net.Radio
import app.homejam.net.RadioEntry
import app.homejam.net.Track
import app.homejam.player.PlayerRole

/** The radio: the song it began with, what plays, what is still loading, and what the user wants to keep. */
@Composable
fun RadioPage() {
    // Until the new one is there the server only knows the one before.
    if (LocalAccount.current.startsRadio) {
        Box(Modifier.fillMaxSize(), Alignment.Center) { Spinner() }
        return
    }
    Loaded<LastRadio>(LastRadio.PATH, "radio", "library", "likes") { last ->
        val radio = last.radio
        if (radio != null) {
            RadioView(radio)
        } else {
            ListPage(text(R.string.radio), plain = true) {
                item("none") { Notice(Icons.Radio, text(R.string.radio_none), text(R.string.radio_none_note)) }
            }
        }
    }
}

@Composable
private fun RadioView(radio: Radio) {
    val account = LocalAccount.current
    val player = account.player
    val seed = rememberAnswer<Track>("/api/tracks/${radio.seedTrackId}", "library", "likes").value
    val tracks = listOfNotNull(seed) + radio.entries.mapNotNull(RadioEntry::track)
    val context = PlayerContext(PlayerContext.RADIO, radio.seedTrackId)
    val active = player.role != PlayerRole.PARTY && player.context == context

    fun play(track: Track) {
        val position = if (active) player.queue.indexOfFirst { it.id == track.id } else -1
        if (position >= 0) account.sync.jump(position) else account.sync.playContext(tracks, tracks.indexOf(track), context)
    }

    fun toggle() {
        if (active) return account.sync.toggle()
        // After what was heard already.
        val next = radio.entries.firstOrNull { it.track != null && it.result == null }?.track ?: tracks.firstOrNull()
        next?.let(::play)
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
                        icon = if (plays) Icons.PauseFilled else Icons.PlayFilled, enabled = tracks.any(account.sync::isPlayable),
                    )
                }
            }
        }
        noticeText(radio.notice)?.let { notice ->
            item("notice") {
                Label(
                    text(notice),
                    Modifier.padding(horizontal = 16.dp, vertical = 12.dp).fillMaxWidth().ground(Role.RAISED, Shapes.card).padding(16.dp),
                    Type.second,
                )
            }
        }
        if (radio.starting) {
            item("starting") {
                Row(Modifier.padding(16.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                    Spinner(20.dp)
                    Label(text(R.string.radio_starting), role = Role.MUTED)
                }
            }
        }
        items(radio.entries.distinctBy(RadioEntry::youtubeId), RadioEntry::youtubeId) { entry ->
            EntryRow(entry, Modifier.animateItem()) { play(it) }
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
    val radio = rememberAnswer<LastRadio>(LastRadio.PATH, "radio").value?.radio
    val name = if (radio?.seedTrackId == account.player.context.id) text(R.string.radio_of, radio?.title.orEmpty()) else text(R.string.radio)
    Box(
        Modifier.fillMaxWidth().clip(Shapes.round).tap { ui.open(Route.Radio) }.heightIn(min = 44.dp).padding(horizontal = 12.dp),
        Alignment.Center,
    ) { PlaceLine(name, Type.second, TextAlign.Center) }
}
