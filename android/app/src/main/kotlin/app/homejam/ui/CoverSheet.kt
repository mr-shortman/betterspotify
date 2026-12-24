package app.homejam.ui

import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import app.homejam.Account
import app.homejam.App
import app.homejam.R
import app.homejam.errorText
import app.homejam.net.ApiException
import app.homejam.net.ApiJson
import app.homejam.net.CoverChoice
import app.homejam.net.FoundCover
import app.homejam.net.MediaPath
import app.homejam.net.Track
import app.homejam.net.get
import coil3.SingletonImageLoader
import coil3.request.ErrorResult
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.request.allowHardware
import coil3.size.Scale
import coil3.toBitmap
import java.io.ByteArrayOutputStream
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** What the user picked: a cover on the server, one of YouTube Music, a picture of the phone, or none. */
private sealed interface Pick {
    data class Server(val coverId: String) : Pick
    data class Online(val url: String) : Pick
    data class Own(val uri: Uri) : Pick
    data object None : Pick
}

/** Chooses the cover of a song, or of all songs of an album. */
@Composable
fun ChangeCover(change: CoverChange, onClose: () -> Unit) {
    val account = LocalAccount.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val server = (context.applicationContext as App).settings.server
    val track = change.track
    val shown = (if (change.album != null) change.album.coverYoutubeId else track.cover)?.let(Pick::Server) ?: Pick.None
    var pick by remember { mutableStateOf(shown) }
    var own by remember { mutableStateOf<Uri?>(null) }
    var wholeAlbum by remember { mutableStateOf(change.album != null) }
    var choices by remember { mutableStateOf<List<CoverChoice>?>(null) }
    var found by remember { mutableStateOf<List<FoundCover>?>(null) }
    var notFound by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val gallery = rememberLauncherForActivityResult(PickVisualMedia()) { uri ->
        if (uri != null) {
            own = uri
            pick = Pick.Own(uri)
        }
    }

    LaunchedEffect(Unit) {
        try {
            choices = account.api.get("/api/tracks/${track.id}/covers")
        } catch (e: IOException) {
            choices = emptyList()
            error = context.errorText(e)
        }
    }
    LaunchedEffect(Unit) {
        try {
            found = account.api.get("/api/tracks/${track.id}/covers/search")
        } catch (e: IOException) {
            found = emptyList()
            notFound = context.errorText(e)
        }
    }

    fun save() {
        busy = true
        error = null
        scope.launch {
            try {
                val saved = send(account, context, track, pick, wholeAlbum)
                account.player.updateTrack(track.id) { saved }
                account.live.bump("library")
                account.live.bump("playlists")
                account.say(R.string.cover_changed, if (wholeAlbum) track.album?.title ?: track.title else track.title)
                onClose()
            } catch (e: IOException) {
                error = context.errorText(e)
            } finally {
                busy = false
            }
        }
    }

    Sheet(onClose, whole = true) {
        Heading(text(R.string.change_cover), Modifier.padding(horizontal = 24.dp, vertical = 8.dp))
        LazyVerticalGrid(
            GridCells.Adaptive(96.dp), Modifier.weight(1f, fill = false), contentPadding = PaddingValues(horizontal = 24.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp), horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            val here = choices
            if (here == null) whole { Waiting() } else {
                items(here, { "server-${it.coverId}" }) { choice ->
                    val label = when {
                        choice.kind == "current" -> text(R.string.cover_current)
                        // For an album "Original" would not say of which song.
                        choice.kind == "original" && change.album == null -> text(R.string.cover_original)
                        else -> choice.title
                    }
                    val value = Pick.Server(choice.coverId)
                    CoverTile(label, null, pick == value, { pick = value }) { Remote(server + MediaPath.coverChoice(choice.coverId), shape = Shapes.card) }
                }
            }
            own?.let { uri ->
                item("own") {
                    val value = Pick.Own(uri)
                    CoverTile(text(R.string.cover_own), null, pick == value, { pick = value }) { Remote(uri.toString(), shape = Shapes.card) }
                }
            }
            item("none") {
                CoverTile(text(R.string.cover_none), null, pick == Pick.None, { pick = Pick.None }) {
                    Box(Modifier.aspectRatio(1f).ground(Role.RAISED, Shapes.card), Alignment.Center) { Glyph(Icons.ImageOff, Role.MUTED, size = 28.dp) }
                }
            }
            whole {
                QuietButton(
                    text(R.string.cover_upload), { gallery.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly)) },
                    icon = Icons.ImageUp,
                )
            }
            whole { Heading(text(R.string.cover_online), Modifier.padding(top = 6.dp), Type.title) }
            val online = found
            when {
                online == null -> whole { Waiting() }
                online.isEmpty() -> whole {
                    Label(notFound ?: text(R.string.cover_nothing_online), style = Type.second, role = Role.MUTED)
                }
                else -> items(online, { "online-${it.url}" }) { cover ->
                    val kind = when (cover.kind) {
                        "single" -> R.string.cover_single
                        "ep" -> R.string.cover_ep
                        "song" -> R.string.cover_song
                        else -> R.string.album
                    }
                    val value = Pick.Online(cover.url)
                    CoverTile(cover.title, listOfNotNull(text(kind), cover.year?.toString()).joinToString(" · "), pick == value, { pick = value }) {
                        Remote(cover.url, shape = Shapes.card)
                    }
                }
            }
        }
        Column(Modifier.padding(horizontal = 24.dp).padding(bottom = 20.dp), Arrangement.spacedBy(8.dp)) {
            val album = track.album
            if (change.album == null && album != null) {
                SwitchRow(text(R.string.cover_whole_album, album.title), wholeAlbum, { wholeAlbum = it })
            }
            error?.let { Label(it, style = Type.second, role = Role.DANGER) }
            MainButton(text(R.string.save), ::save, Modifier.fillMaxWidth(), enabled = pick != shown || wholeAlbum, busy = busy)
        }
    }
}

private fun LazyGridScope.whole(content: @Composable () -> Unit) = item(span = { GridItemSpan(maxLineSpan) }) { content() }

@Composable
private fun Waiting() = Box(Modifier.fillMaxWidth().padding(16.dp), Alignment.Center) { Spinner() }

@Composable
private fun CoverTile(title: String, second: String?, chosen: Boolean, onClick: () -> Unit, picture: @Composable () -> Unit) =
    // Round only at the picture: below, the corners would cut into the title.
    Column(Modifier.clip(RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp)).tap(onClick = onClick).semantics { selected = chosen }) {
        val colors = LocalColors.current
        Box(if (chosen) Modifier.border(3.dp, colors[Role.ACCENT], Shapes.card) else Modifier, Alignment.BottomEnd) {
            picture()
            if (chosen) {
                Box(Modifier.padding(8.dp).size(24.dp).ground(Role.ACCENT, Shapes.round), Alignment.Center) {
                    Glyph(Icons.Check, Role.ON_ACCENT, size = 16.dp)
                }
            }
        }
        Label(title, Modifier.padding(top = 6.dp), Type.second, lines = 1)
        if (second != null) Label(second, style = Type.small, role = Role.MUTED, lines = 1)
    }

private suspend fun send(account: Account, context: Context, track: Track, pick: Pick, wholeAlbum: Boolean): Track {
    val path = "/api/tracks/${track.id}/cover"
    val answer = if (pick is Pick.Own) {
        account.api.upload("$path?whole_album=$wholeAlbum", jpegOf(context, pick.uri))
    } else {
        account.api.send("PUT", path, buildJsonObject {
            when (pick) {
                is Pick.Server -> put("cover_id", pick.coverId)
                is Pick.Online -> put("url", pick.url)
                else -> Unit
            }
            put("whole_album", wholeAlbum)
        })
    }
    return ApiJson.decodeFromString(answer)
}

/** Photos of a phone are larger than the server takes, and often in a format it does not know. */
private suspend fun jpegOf(context: Context, uri: Uri): ByteArray {
    val request = ImageRequest.Builder(context).data(uri).size(PICTURE).scale(Scale.FILL).allowHardware(false).build()
    return when (val result = SingletonImageLoader.get(context).execute(request)) {
        is SuccessResult -> withContext(Dispatchers.Default) {
            ByteArrayOutputStream().also { result.image.toBitmap().compress(Bitmap.CompressFormat.JPEG, QUALITY, it) }.toByteArray()
        }
        is ErrorResult -> throw ApiException(400, "invalid_image")
    }
}

private const val PICTURE = 1000
private const val QUALITY = 92
