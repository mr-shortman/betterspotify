package app.betterspotify.ui

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import app.betterspotify.R
import app.betterspotify.Toast
import app.betterspotify.ToastAction
import app.betterspotify.errorText
import app.betterspotify.net.PlayerContext
import app.betterspotify.net.Playlist
import app.betterspotify.net.PlaylistDetail
import app.betterspotify.net.PlaylistEntry
import app.betterspotify.net.PlaylistMerge
import app.betterspotify.net.request
import app.betterspotify.offline.OfflineSource
import java.io.IOException
import java.text.Collator
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private val SORTS = listOf(
    "custom" to R.string.sort_custom, "added" to R.string.sort_added, "title" to R.string.sort_title,
    "artist" to R.string.sort_artist, "album" to R.string.sort_album, "duration" to R.string.sort_duration,
)

/** Sorting is a view: the arranged order stays for everybody. Equal ones keep their order, what is missing comes last. */
private fun sorted(entries: List<PlaylistEntry>, by: String): List<PlaylistEntry> {
    val names = Collator.getInstance()
    fun byName(name: (PlaylistEntry) -> String?) = entries.sortedWith { a, b ->
        val (left, right) = name(a) to name(b)
        if (left == null || right == null) compareValues(left == null, right == null) else names.compare(left, right)
    }
    return when (by) {
        "added" -> entries.sortedByDescending(PlaylistEntry::addedAt)
        "title" -> byName { it.track.title }
        "artist" -> byName { it.track.artist.name }
        "album" -> byName { it.track.album?.title }
        "duration" -> entries.sortedBy { it.track.durationS ?: Int.MAX_VALUE }
        else -> entries
    }
}

private enum class PlaylistDialog { EDIT, DELETE, FORK, MERGE, MENU }

@Composable
fun PlaylistPage(id: Long) = Loaded<PlaylistDetail>("/api/playlists/$id", "playlists", "library", "likes") { playlist ->
    val account = LocalAccount.current
    val ui = LocalUi.current
    val online = account.connectivity.online
    var sort by remember { mutableStateOf(account.settings.sort("playlist:$id") ?: "custom") }
    var dialog by remember { mutableStateOf<PlaylistDialog?>(null) }

    /** The new order, and what was removed, until the server confirms it. */
    var order by remember { mutableStateOf<List<Long>?>(null) }
    var removed by remember { mutableStateOf(emptySet<Long>()) }
    LaunchedEffect(playlist) {
        order = null
        removed = emptySet()
    }
    val entries = remember(playlist, order, removed, sort) {
        val left = playlist.entries.filter { it.track.id !in removed }
        val place = order?.withIndex()?.associate { (position, track) -> track to position }
        if (place != null) left.sortedBy { place[it.track.id] ?: Int.MAX_VALUE } else sorted(left, sort)
    }
    val tracks = remember(entries) { entries.map(PlaylistEntry::track) }
    val context = PlayerContext("playlist", id)
    val body = { ids: List<Long> -> buildJsonObject { put("track_ids", JsonArray(ids.map(::JsonPrimitive))) } }

    val removedText = text(R.string.removed_from, playlist.name)
    fun remove(track: Long) {
        removed = removed + track
        account.attempt(undo = { removed = removed - track }) {
            account.api.send("DELETE", "/api/playlists/$id/tracks", body(listOf(track)))
            // The place is lost, but a swipe by mistake can be taken back.
            account.toast = Toast(removedText, ToastAction(R.string.undo) {
                account.attempt { account.api.send("POST", "/api/playlists/$id/tracks", body(listOf(track))) }
            })
        }
    }

    val list = rememberLazyListState()
    val reorder = rememberReorder(list)
    val movable = playlist.canReorder && sort == "custom" && online && entries.size > 1
    SideEffect {
        reorder.canMove = { it is Long }
        reorder.move = { from, to ->
            val ids = tracks.map { it.id }.toMutableList()
            val at = ids.indexOf(from)
            val target = ids.indexOf(to)
            if (at >= 0 && target >= 0) {
                ids.add(target, ids.removeAt(at))
                order = ids
            }
        }
        reorder.drop = {
            order?.let { ids ->
                account.attempt(undo = { order = null }) {
                    account.api.send("PATCH", "/api/playlists/$id/tracks/order", body(ids))
                }
            }
        }
    }

    ListPage(playlist.name, list, actions = {
        IconButton(Icons.EllipsisVertical, text(R.string.more), { dialog = PlaylistDialog.MENU })
    }) {
        item("head") {
            val kind = when (playlist.visibility) {
                "private" -> R.string.playlist_private
                "shared" -> R.string.playlist_shared
                else -> R.string.playlist_together
            }
            ListHead(
                playlist.name, tracks, kind = text(kind),
                second = { if (!playlist.isOwner) Label(text(R.string.by, playlist.owner.username), style = Type.second) },
                note = playlist.description,
                picture = { PlaylistCover(playlist.playlist, it, large = true, shape = Shapes.card) },
            ) {
                PlayButtons(tracks, context)
                DownloadButton(OfflineSource.of(playlist))
                if (!playlist.isOwner) {
                    IconButton(
                        if (playlist.followed) Icons.BookmarkFilled else Icons.Bookmark,
                        text(if (playlist.followed) R.string.unfollow else R.string.follow),
                        {
                            account.attempt {
                                account.api.send(if (playlist.followed) "DELETE" else "PUT", "/api/playlists/$id/follow")
                                account.live.bump("playlists")
                            }
                        },
                        ground = Role.RAISED, enabled = online, active = playlist.followed,
                    )
                }
            }
        }
        if (playlist.entries.size > 1) {
            item("sort") {
                SortButton(SORTS, sort, Modifier.padding(start = 8.dp, top = 8.dp)) {
                    sort = it
                    account.settings.setSort("playlist:$id", it)
                }
            }
        }
        if (entries.isEmpty()) item("empty") { Notice(Icons.ListMusic, text(R.string.playlist_empty), text(R.string.playlist_empty_note)) }
        itemsIndexed(entries, { _, entry -> entry.track.id }) { index, entry ->
            TrackRow(
                entry.track, if (movable) Modifier.reorderable(this, reorder, entry.track.id) else Modifier.animateItem(),
                remove = if (entry.canRemove) ({ remove(entry.track.id) }) else null,
                handle = if (!movable) null else ({
                    Glyph(
                        Icons.GripVertical, Role.MUTED, Modifier.grip(reorder, entry.track.id).padding(12.dp), 20.dp,
                        text(R.string.move),
                    )
                }),
            ) { account.sync.playContext(tracks, index, context) }
        }
    }

    val close = { dialog = null }
    when (dialog) {
        PlaylistDialog.MENU -> Sheet(close) {
            if (playlist.isOwner) MenuItem(Icons.Pencil, text(R.string.edit_details), { dialog = PlaylistDialog.EDIT }, online)
            MenuItem(Icons.ListPlus, text(R.string.merge), { dialog = PlaylistDialog.MERGE }, online && tracks.isNotEmpty())
            MenuItem(Icons.GitFork, text(R.string.fork), { dialog = PlaylistDialog.FORK }, online)
            if (playlist.isOwner) MenuItem(Icons.Trash2, text(R.string.delete_playlist), { dialog = PlaylistDialog.DELETE }, online, danger = true)
        }
        PlaylistDialog.EDIT -> PlaylistForm(playlist, close)
        PlaylistDialog.FORK -> ForkPlaylist(playlist, close)
        PlaylistDialog.MERGE -> MergePlaylist(playlist, close)
        PlaylistDialog.DELETE -> Confirm(
            text(R.string.delete_playlist_title, playlist.name), text(R.string.delete_playlist_text), text(R.string.delete), close, danger = true,
        ) {
            account.attempt {
                account.api.send("DELETE", "/api/playlists/$id")
                account.live.bump("playlists")
                ui.back()
            }
        }
        null -> Unit
    }
}

@Composable
private fun ForkPlaylist(playlist: PlaylistDetail, onClose: () -> Unit) {
    val account = LocalAccount.current
    val ui = LocalUi.current
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val copy = if (playlist.isOwner) text(R.string.fork_name, playlist.name.take(90)) else playlist.name
    var name by remember { mutableStateOf(copy) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    FormSheet(
        text(R.string.fork), onClose,
        {
            busy = true
            scope.launch {
                try {
                    val made: Playlist = account.api.request(
                        "POST", "/api/playlists/${playlist.id}/fork", buildJsonObject { put("name", name.trim()) },
                    )
                    account.live.bump("playlists")
                    onClose()
                    ui.open(Route.Playlist(made.id))
                } catch (e: IOException) {
                    error = context.errorText(e)
                } finally {
                    busy = false
                }
            }
        },
        busy, name.isNotBlank(), error, text(R.string.fork_do),
    ) {
        Label(text(R.string.fork_note, playlist.name), role = Role.MUTED)
        Field(name, { name = it }, text(R.string.name))
    }
}

/** Adds all tracks of this playlist to another one. */
@Composable
private fun MergePlaylist(playlist: PlaylistDetail, onClose: () -> Unit) {
    val account = LocalAccount.current
    val lists = rememberAnswer<List<Playlist>>("/api/playlists?scope=library", "playlists").value.orEmpty()
    Sheet(onClose, whole = true) {
        Heading(text(R.string.merge), Modifier.padding(horizontal = 24.dp, vertical = 8.dp))
        LazyColumn(Modifier.weight(1f, fill = false)) {
            items(lists.filter { it.canAdd && it.id != playlist.id }, Playlist::id) { list ->
                Row(Modifier.padding(horizontal = 8.dp)) {
                    ResultRow(list.name, plural(R.plurals.tracks, list.trackCount), onClick = {
                        onClose()
                        account.attempt {
                            val merged: PlaylistMerge = account.api.request("POST", "/api/playlists/merge", buildJsonObject {
                                put("source_ids", JsonArray(listOf(JsonPrimitive(playlist.id))))
                                put("target_id", list.id)
                            })
                            account.live.bump("playlists")
                            account.say(R.string.merged, merged.added, list.name)
                        }
                    }) { PlaylistCover(list, it) }
                }
            }
        }
    }
}
