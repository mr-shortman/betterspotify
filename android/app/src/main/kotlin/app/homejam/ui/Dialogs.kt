package app.homejam.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import app.homejam.R
import app.homejam.errorText
import app.homejam.net.PlayerContext
import app.homejam.net.Playlist
import app.homejam.net.PlaylistDetail
import app.homejam.net.Track
import app.homejam.net.TrackPlaylist
import app.homejam.net.request
import app.homejam.offline.OfflineSource
import app.homejam.ringtone.Ringtones
import java.io.IOException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** Everything that opens above the pages and the player. */
@Composable
fun Dialogs() {
    val account = LocalAccount.current
    val ui = LocalUi.current
    when (ui.panel) {
        Panel.QUEUE -> QueueSheet { ui.panel = null }
        Panel.DEVICES -> DevicesSheet { ui.panel = null }
        null -> Unit
    }
    InvitationAlert()
    ui.menu?.let { menu -> Sheet({ ui.menu = null }) { TrackMenuItems(menu) } }
    ui.playlistsOf?.let { track -> PlaylistsOfTrack(track) { ui.playlistsOf = null } }
    ui.edits?.let { track -> EditTrack(track) { ui.edits = null } }
    ui.changesCover?.let { change -> ChangeCover(change) { ui.changesCover = null } }
    ui.ringtoneOf?.let { track -> RingtoneSheet(track) { ui.ringtoneOf = null } }
    ui.shares?.let { track ->
        Confirm(text(R.string.share_title), text(R.string.share_text, track.title), text(R.string.share), { ui.shares = null }) {
            setPrivate(account, track, false)
        }
    }
    ui.deletes?.let { track ->
        Confirm(text(R.string.delete_title), text(R.string.delete_text, track.title), text(R.string.delete), { ui.deletes = null }, danger = true) {
            account.attempt {
                account.api.send("DELETE", "/api/tracks/${track.id}")
                account.live.bump("library")
            }
        }
    }
    ui.removesDownload?.let { key ->
        Confirm(
            text(R.string.remove_download_title), text(R.string.remove_download_text), text(R.string.remove),
            { ui.askToRemoveDownload(null) }, danger = true,
        ) { account.downloads.remove(key) }
    }
}

private fun setPrivate(account: app.homejam.Account, track: Track, value: Boolean) {
    account.attempt {
        account.api.send("PUT", "/api/tracks/${track.id}/visibility", buildJsonObject { put("private", value) })
        account.say(if (value) R.string.made_private else R.string.shared, track.title)
        account.live.bump("library")
    }
}

@Composable
private fun ColumnScope.TrackMenuItems(menu: TrackMenu) {
    val account = LocalAccount.current
    val ui = LocalUi.current
    val track = menu.track
    val online = account.connectivity.online
    val playable = account.sync.isPlayable(track)

    /** Closes the menu first. */
    fun then(run: () -> Unit): () -> Unit = {
        ui.menu = null
        run()
    }
    ResultRow(track.title, listOfNotNull(track.artist.name, track.album?.title).joinToString(" · "), Modifier.padding(horizontal = 8.dp)) {
        Cover(track, it)
    }
    track.sourceAudio?.let { audio ->
        Label(text(R.string.source_audio, audio.format), Modifier.padding(horizontal = 16.dp), Type.small, Role.MUTED)
    }
    MenuLine()
    Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(bottom = 12.dp)) {
        // Loaded by the radio: it may be gone in two days, so there is nothing to download or to share yet.
        val borrowed = account.isBorrowed(track)
        if (borrowed) MenuItem(Icons.BookmarkPlus, text(R.string.radio_keep), then { account.keep(track) }, online)
        MenuItem(Icons.CornerDownRight, text(R.string.track_next), then { account.playNext(track) }, playable)
        MenuItem(Icons.ListEnd, text(R.string.track_queue), then { account.addToQueue(listOf(track)) }, playable)
        val liked = account.isLiked(track)
        MenuItem(
            if (liked) Icons.HeartFilled else Icons.Heart, text(if (liked) R.string.track_unlike else R.string.track_like),
            then { account.toggleLike(track) }, online,
        )
        MenuItem(Icons.ListPlus, text(R.string.track_playlists), then { ui.playlistsOf = track }, online)
        val source = OfflineSource.track(track.id)
        if (account.downloads.plan?.contains(source) == true) {
            MenuItem(Icons.CircleX, text(R.string.remove_download), then { account.downloads.remove(source) })
        } else if (!borrowed) {
            MenuItem(
                Icons.ArrowDownToLine, text(R.string.download),
                then {
                    ui.askForNotifications()
                    account.downloads.add(OfflineSource.of(track))
                    account.say(if (account.downloads.waitsForWifi) R.string.download_waits else R.string.download_started, track.title)
                },
                online && track.isReady,
            )
        }
        menu.remove?.let { MenuItem(Icons.ListX, text(R.string.remove_from_playlist), then(it), online) }
        MenuLine()
        MenuItem(Icons.User, text(R.string.go_to_artist), { ui.open(Route.Artist(track.artist.id)) })
        track.album?.takeIf { !borrowed }?.let { MenuItem(Icons.Disc3, text(R.string.go_to_album), { ui.open(Route.Album(it.id)) }) }
        MenuItem(Icons.Radio, text(R.string.go_to_radio), {
            account.startRadio(track)
            ui.open(Route.Radio(track.id))
        }, account.canStartRadio(track))
        MenuItem(Icons.AudioLines, text(R.string.similar), { ui.open(Route.Similar(track.id)) }, online && track.isReady)
        MenuLine()
        MenuItem(Icons.Pencil, text(R.string.edit_details), then { ui.edits = track }, online)
        MenuItem(Icons.Image, text(R.string.change_cover), then { ui.changesCover = CoverChange(track) }, online)
        if (Ringtones.supported) MenuItem(Icons.BellRing, text(R.string.ringtone_set), then { ui.ringtoneOf = track }, playable)
        if (track.private && !borrowed) {
            MenuItem(Icons.Users, text(R.string.share_with_all), then { ui.shares = track }, online)
        } else if (track.canMakePrivate && !borrowed) {
            MenuItem(Icons.Lock, text(R.string.make_private), then { setPrivate(account, track, true) }, online)
        }
        track.sourceUrl?.let { url ->
            val label = if (track.soundcloudUrl != null) R.string.open_soundcloud else R.string.open_youtube
            MenuItem(Icons.ExternalLink, text(label), then { ui.browse(url) }, online)
        }
        if (track.canDelete) MenuItem(Icons.Trash2, text(R.string.delete), then { ui.deletes = track }, online, danger = true)
    }
}

/** In which playlists a track is: checkboxes that count at once, without a save button. */
@Composable
private fun PlaylistsOfTrack(track: Track, onClose: () -> Unit) {
    val account = LocalAccount.current
    val lists = rememberAnswer<List<Playlist>>("/api/playlists?scope=library", "playlists")
    val members = rememberAnswer<List<TrackPlaylist>>("/api/tracks/${track.id}/playlists", "playlists")
    /** What the user chose and the server has not confirmed yet. */
    val chosen = remember { mutableStateMapOf<Long, Boolean>() }
    var creates by remember { mutableStateOf(false) }

    fun set(list: Playlist, on: Boolean) {
        chosen[list.id] = on
        account.attempt(undo = { chosen.remove(list.id) }) {
            account.api.send(if (on) "POST" else "DELETE", "/api/playlists/${list.id}/tracks", buildJsonObject {
                putJsonArray("track_ids") { add(track.id) }
            })
            if (on) account.sync.acceptSuggestion(track.id, PlayerContext("playlist", list.id))
            account.live.bump("playlists")
        }
    }
    Sheet(onClose, whole = true) {
        Heading(text(R.string.track_playlists), Modifier.padding(horizontal = 24.dp, vertical = 8.dp))
        val loaded = lists.value
        val there = members.value
        if (loaded == null || there == null) {
            Column(Modifier.fillMaxWidth().padding(40.dp), horizontalAlignment = Alignment.CenterHorizontally) { Spinner() }
            return@Sheet
        }
        // The last changed one comes first; here no row may move away under the finger.
        val order = remember { loaded.map(Playlist::id) }
        val sorted = loaded.filter(Playlist::canAdd).sortedBy { order.indexOf(it.id) }
        LazyColumn(Modifier.weight(1f, fill = false)) {
            item { MenuItem(Icons.Plus, text(R.string.new_playlist), { creates = true }) }
            items(sorted, Playlist::id) { list ->
                val entry = there.find { it.playlistId == list.id }
                val on = chosen[list.id] ?: (entry != null)
                ResultRow(
                    list.name, plural(R.plurals.tracks, list.trackCount), Modifier.padding(horizontal = 8.dp),
                    enabled = !on || entry?.canRemove != false,
                    onClick = { set(list, !on) },
                    trailing = {
                        Glyph(if (on) Icons.SquareCheck else Icons.Square, if (on) Role.ACCENT else Role.MUTED, Modifier.padding(12.dp), 24.dp)
                    },
                ) { PlaylistCover(list, it) }
            }
        }
    }
    if (creates) PlaylistForm(null, { creates = false }) { set(it, true) }
}

/** Makes a playlist or changes its details. */
@Composable
fun PlaylistForm(list: PlaylistDetail?, onClose: () -> Unit, onSaved: (Playlist) -> Unit = {}) {
    val account = LocalAccount.current
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var name by remember { mutableStateOf(list?.name.orEmpty()) }
    var note by remember { mutableStateOf(list?.description.orEmpty()) }
    var visibility by remember { mutableStateOf(list?.visibility ?: "private") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    fun save() {
        if (busy || name.isBlank()) return
        busy = true
        error = null
        scope.launch {
            try {
                val saved: Playlist = account.api.request(
                    if (list == null) "POST" else "PATCH", if (list == null) "/api/playlists" else "/api/playlists/${list.id}",
                    buildJsonObject {
                        put("name", name.trim())
                        put("description", note.trim())
                        put("visibility", visibility)
                    },
                )
                account.live.bump("playlists")
                onSaved(saved)
                onClose()
            } catch (e: IOException) {
                error = context.errorText(e)
            } finally {
                busy = false
            }
        }
    }
    FormSheet(text(if (list == null) R.string.new_playlist else R.string.edit_details), onClose, ::save, busy, name.isNotBlank(), error) {
        Field(name, { name = it }, text(R.string.name), keyboard = SENTENCES)
        Field(note, { note = it }, text(R.string.description), lines = 4, keyboard = SENTENCES.copy(imeAction = ImeAction.Default))
        Label(text(R.string.visible_to), style = Type.second, role = Role.MUTED)
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
            for ((value, label) in VISIBILITIES) Chip(text(label), visibility == value, { visibility = value })
        }
    }
}

private val SENTENCES = KeyboardOptions(KeyboardCapitalization.Sentences, imeAction = ImeAction.Next)
val VISIBILITIES = listOf("private" to R.string.visible_me, "shared" to R.string.visible_all, "collaborative" to R.string.visible_together)

/** A sheet with fields and a button that saves them. */
@Composable
fun FormSheet(
    title: String,
    onClose: () -> Unit,
    onSave: () -> Unit,
    busy: Boolean,
    enabled: Boolean,
    error: String?,
    save: String = text(R.string.save),
    fields: @Composable ColumnScope.() -> Unit,
) = Sheet(onClose) {
    Column(
        Modifier.imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp).padding(bottom = 20.dp),
        Arrangement.spacedBy(12.dp),
    ) {
        Heading(title, Modifier.padding(bottom = 4.dp))
        fields()
        if (error != null) Label(error, style = Type.second, role = Role.DANGER)
        MainButton(save, onSave, Modifier.fillMaxWidth().padding(top = 8.dp), enabled = enabled, busy = busy)
    }
}

@Composable
private fun EditTrack(track: Track, onClose: () -> Unit) {
    val account = LocalAccount.current
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var title by remember { mutableStateOf(track.title) }
    var artist by remember { mutableStateOf(track.artist.name) }
    var album by remember { mutableStateOf(track.album?.title.orEmpty()) }
    var year by remember { mutableStateOf(track.year?.toString().orEmpty()) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val valid = title.isNotBlank() && artist.isNotBlank() && (year.isBlank() || year.trim().toIntOrNull() != null)
    fun save() {
        val changes = buildJsonObject {
            if (title.trim() != track.title) put("title", title.trim())
            if (artist.trim() != track.artist.name) put("artist", artist.trim())
            val newAlbum = album.trim().ifEmpty { null }
            if (newAlbum != track.album?.title) put("album", newAlbum)
            val newYear = year.trim().toIntOrNull()
            if (newYear != track.year) if (newYear == null) put("year", JsonNull) else put("year", newYear)
        }
        if (changes.isEmpty()) return onClose()
        busy = true
        error = null
        scope.launch {
            try {
                val saved: Track = account.api.request("PATCH", "/api/tracks/${track.id}", changes)
                account.player.updateTrack(track.id) { saved }
                account.live.bump("library")
                onClose()
            } catch (e: IOException) {
                error = context.errorText(e)
            } finally {
                busy = false
            }
        }
    }
    FormSheet(text(R.string.edit_details), onClose, ::save, busy, valid, error) {
        Field(title, { title = it }, text(R.string.title), keyboard = SENTENCES)
        Field(artist, { artist = it }, text(R.string.artist), keyboard = SENTENCES)
        Field(album, { album = it }, text(R.string.album), keyboard = SENTENCES)
        Field(year, { year = it }, text(R.string.year), keyboard = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Done))
        Label(text(R.string.edit_note), style = Type.second, role = Role.MUTED)
    }
}
