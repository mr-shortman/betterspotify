package app.homejam.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import app.homejam.App
import app.homejam.R
import app.homejam.net.HomeData
import app.homejam.net.PlayerContext
import app.homejam.net.Playlist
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
        item { Shortcuts(home.playlists) }
        shelf(R.string.rediscover, home.rediscover)
        shelf(R.string.recently_added, home.recentlyAdded)
        if (home.recentlyPlayed.isNotEmpty()) {
            item { PartTitle(text(R.string.recently_played)) }
            itemsIndexed(home.recentlyPlayed.take(8), { index, track -> "played-$index-${track.id}" }) { index, track ->
                TrackRow(track) { account.sync.playContext(home.recentlyPlayed, index, PlayerContext("tracks")) }
            }
        }
    }
}

private fun androidx.compose.foundation.lazy.LazyListScope.shelf(title: Int, tracks: List<Track>) {
    if (tracks.isEmpty()) return
    item { PartTitle(text(title)) }
    item {
        val account = LocalAccount.current
        val ui = LocalUi.current
        LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            itemsIndexed(tracks, { index, track -> "$index-${track.id}" }) { index, track ->
                Tile(
                    track.title, track.artist.name, Modifier.width(148.dp).alpha(if (track.isReady) 1f else 0.45f),
                    private = track.private,
                    onLongClick = { ui.menu = TrackMenu(track) },
                    onClick = { if (track.isReady) account.sync.playContext(tracks, index, PlayerContext("tracks")) },
                ) { Cover(track, it, large = true, shape = Shapes.card) }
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
                            Type.second.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.Medium), lines = 2,
                        )
                    }
                }
                if (row.size == 1) Spacer(Modifier.weight(1f))
            }
        }
    }
}
