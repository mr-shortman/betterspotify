package app.homejam.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.homejam.R
import app.homejam.net.PlayerContext
import app.homejam.net.Playlist
import app.homejam.net.Track
import app.homejam.player.ShuffleMode

/** The shuffle switch of the player as a list with this context shows it. It never starts or changes the track. */
@Composable
fun ShuffleButton(context: PlayerContext, ground: Role? = null) {
    val account = LocalAccount.current
    val mode = account.player.shuffleMode(context)
    val smart = mode == ShuffleMode.SMART
    Box {
        IconButton(
            Icons.Shuffle, text(if (smart) R.string.shuffle_smart else R.string.shuffle), { account.sync.setShuffle(mode.next(context)) },
            ground = ground, active = mode != ShuffleMode.OFF,
        )
        if (smart) {
            Box(Modifier.align(Alignment.TopEnd).size(18.dp).ground(Role.TEXT, Shapes.round), Alignment.Center) {
                Glyph(Icons.Sparkle, Role.CANVAS, size = 12.dp)
            }
        }
    }
}

/** The playlist that plays, when the user may add songs to it. */
@Composable
fun rememberPlayingList(): Playlist? {
    val context = LocalAccount.current.player.context
    if (context.type != "playlist") return null
    val lists = rememberAnswer<List<Playlist>>("/api/playlists?scope=library", "playlists").value
    return lists?.firstOrNull { it.id == context.id && it.canAdd }
}

/** Takes a song of the smart shuffle into the list that plays: one tap. Nothing when the playlist belongs to somebody else. */
@Composable
fun KeepSuggestionButton(track: Track, list: Playlist?, large: Boolean = false) {
    val account = LocalAccount.current
    val size = if (large) 46.dp else 44.dp
    val online = account.connectivity.online
    if (list != null) {
        IconButton(
            Icons.ListPlus, text(R.string.suggestion_add, list.name), { account.addSuggestion(track, list) }, size = size,
            glyph = if (large) 26.dp else 20.dp, enabled = online,
        )
    } else if (account.player.context.type == "liked" && !large) {
        // The large player has a heart of its own.
        IconButton(Icons.Heart, text(R.string.track_like), { account.toggleLike(track) }, size = size, glyph = 20.dp, enabled = online)
    }
}
