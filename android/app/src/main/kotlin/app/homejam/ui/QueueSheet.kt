package app.homejam.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import app.homejam.Account
import app.homejam.R
import app.homejam.net.Playlist
import app.homejam.net.Track
import app.homejam.player.PlayerRole
import app.homejam.player.QueueRules

/** A place in the queue; a track can be in it twice. */
private data class Place(val key: String, val index: Int, val track: Track, val by: String?)

private fun places(account: Account, guest: String): List<Place> {
    val player = account.player
    val seen = mutableMapOf<Long, Int>()
    // In a party the entries have names of their own, and of who added them.
    val entries = account.party.entries.takeIf { player.role == PlayerRole.PARTY && it.size == player.queue.size }
    return player.queue.mapIndexed { index, track ->
        val count = seen.merge(track.id, 1, Int::plus)
        val entry = entries?.get(index)
        Place(entry?.let { "entry-${it.id}" } ?: "${track.id}-$count", index, track, entry?.addedBy?.let { it.name ?: guest })
    }.drop(maxOf(0, player.index))
}

/** What comes next: hold the handle to move a song, swipe it away to drop it. */
@Composable
fun QueueSheet(onClose: () -> Unit) = Sheet(onClose, whole = true) {
    val account = LocalAccount.current
    val player = account.player
    val guest = text(R.string.guest_anonymous)
    val current = places(account, guest)

    /** While the finger moves a row: the order it has made. */
    var arranged by remember { mutableStateOf<List<Place>?>(null) }
    val shown = arranged ?: current
    val list = rememberLazyListState()
    val reorder = rememberReorder(list)
    var from by remember { mutableStateOf<Any?>(null) }
    SideEffect {
        val first = shown.firstOrNull()?.key
        reorder.canMove = { key -> key is String && key != first && !key.startsWith("head") }
        reorder.move = { dragged, target ->
            val rows = (arranged ?: current).toMutableList()
            val at = rows.indexOfFirst { it.key == dragged }
            val to = rows.indexOfFirst { it.key == target }
            if (at > 0 && to > 0) {
                from = dragged
                rows.add(to, rows.removeAt(at))
                arranged = rows
            }
        }
        reorder.drop = {
            val rows = arranged
            val at = current.firstOrNull { it.key == from }?.index
            val to = rows?.indexOfFirst { it.key == from }
            if (at != null && to != null && to > 0) account.sync.move(at, player.index + to)
            arranged = null
            from = null
        }
    }
    val queued = player.upcomingQueued
    val playing = if (player.suggested.isEmpty()) null else rememberPlayingList()
    LazyColumn(Modifier.fillMaxSize(), list) {
        val now = shown.firstOrNull()
        if (now != null) {
            item("head-now") { QueueHead(text(R.string.now_playing), null) }
            item(now.key) { QueueRow(now, reorder, playing, Modifier.animateItem(), movable = false) }
        }
        val next = shown.drop(1)
        section("head-queued", R.string.queue_yours, next.take(queued), reorder, playing) { account.sync.clearUpcoming(QueueRules.Part.QUEUED) }
        section("head-next", if (queued > 0) R.string.queue_then else R.string.queue_next_up, next.drop(queued), reorder, playing) {
            account.sync.clearUpcoming(QueueRules.Part.CONTEXT)
        }
        if (next.isEmpty()) {
            item("head-empty") { Notice(Icons.ListMusic, text(R.string.queue_empty), text(R.string.queue_empty_note)) }
        }
        item("head-end") { Spacer(Modifier.height(24.dp)) }
    }
}

private fun LazyListScope.section(
    key: String, title: Int, places: List<Place>, reorder: Reorder, playing: Playlist?, clear: () -> Unit,
) {
    if (places.isEmpty()) return
    item(key) { QueueHead(text(title), clear, Modifier.animateItem()) }
    items(places, Place::key) { QueueRow(it, reorder, playing, Modifier.reorderable(this, reorder, it.key), movable = true) }
}

@Composable
private fun QueueHead(title: String, clear: (() -> Unit)?, modifier: Modifier = Modifier) = Row(
    modifier.fillMaxWidth().padding(start = 24.dp, end = 12.dp, top = 12.dp),
    Arrangement.SpaceBetween,
    Alignment.CenterVertically,
) {
    Label(title, Modifier.padding(vertical = 10.dp), Type.second, Role.MUTED)
    if (clear != null) {
        Label(text(R.string.clear), Modifier.clip(Shapes.round).tap(onClick = clear).padding(12.dp, 10.dp), Type.second, Role.ACCENT)
    }
}

/** [playing] is the playlist that a suggestion of the smart shuffle can be added to. */
@Composable
private fun QueueRow(place: Place, reorder: Reorder, playing: Playlist?, modifier: Modifier, movable: Boolean) {
    val account = LocalAccount.current
    val ui = LocalUi.current
    val track = place.track
    val suggested = account.player.isSuggestion(place.index)
    val mark = if (suggested) text(R.string.suggestion) else null
    val remove = SwipeAction(Icons.X, text(R.string.remove), danger = true, dismisses = true) { account.sync.remove(place.index) }
        .takeIf { movable && reorder.key == null }
    SwipeRow(remove, remove, modifier) {
        ResultRow(
            track.title, listOfNotNull(mark, track.artist.name, place.by).joinToString(" · "), Modifier.padding(horizontal = 8.dp),
            onLongClick = { ui.menu = TrackMenu(track) },
            onClick = { if (movable) account.sync.jump(place.index) else account.sync.toggle() },
            trailing = {
                if (suggested) KeepSuggestionButton(track, playing)
                if (movable) {
                    Glyph(
                        Icons.GripVertical, Role.MUTED, Modifier.grip(reorder, place.key).padding(14.dp), label = text(R.string.move),
                    )
                } else {
                    Spacer(Modifier.padding(4.dp))
                    PlayingBars(account.player.isPlaying)
                    Spacer(Modifier.padding(8.dp))
                }
            },
        ) { Cover(track, it) }
    }
}
