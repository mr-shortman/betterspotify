package app.betterspotify.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import app.betterspotify.App
import app.betterspotify.net.MediaPath
import app.betterspotify.net.Playlist
import app.betterspotify.net.Track
import app.betterspotify.net.escaped
import coil3.compose.AsyncImage
import coil3.request.ImageRequest

/** The cover of a track or album: the downloaded one, otherwise from the server. */
@Composable
fun Cover(youtubeId: String?, modifier: Modifier = Modifier, large: Boolean = false, shape: Shape = Shapes.small) {
    val context = LocalContext.current
    val app = context.applicationContext as App
    val size = if (large) 600 else 120
    val request = youtubeId?.let {
        remember(it, large, app.settings.server) {
            val path = MediaPath.cover(it, size)
            val file = app.files.cover(it, size)
            ImageRequest.Builder(context).data(file ?: (app.settings.server + path))
                // The same picture, wherever it comes from.
                .memoryCacheKey(path).diskCacheKey(app.settings.server + path)
                // Until the large one is there the small one of the list will do.
                .placeholderMemoryCacheKey(MediaPath.cover(it, 120))
                .build()
        }
    }
    Picture(request, modifier, shape)
}

@Composable
fun Cover(track: Track?, modifier: Modifier = Modifier, large: Boolean = false, shape: Shape = Shapes.small) =
    Cover(track?.youtubeId?.takeIf { track.hasCover }, modifier, large, shape)

/** Own cover, or the first four of its tracks. */
@Composable
fun PlaylistCover(list: Playlist, modifier: Modifier = Modifier, large: Boolean = false, shape: Shape = Shapes.small) {
    val covers = list.coverYoutubeIds
    when {
        list.hasCustomCover -> {
            val app = LocalContext.current.applicationContext as App
            Remote("${app.settings.server}/api/playlists/${list.id}/cover?v=${escaped(list.updatedAt)}", modifier, shape)
        }
        covers.size >= 4 -> Column(modifier.aspectRatio(1f).clip(shape)) {
            for (row in covers.take(4).chunked(2)) {
                Row(Modifier.weight(1f)) { for (id in row) Cover(id, Modifier.weight(1f), large, NoShape) }
            }
        }
        else -> Cover(covers.firstOrNull(), modifier, large, shape)
    }
}

private val NoShape = androidx.compose.ui.graphics.RectangleShape

/** A picture from anywhere. The login goes only to the own server (`Api`). */
@Composable
fun Remote(url: String?, modifier: Modifier = Modifier, shape: Shape = Shapes.small, icon: ImageVector = Icons.Music) {
    val context = LocalContext.current
    Picture(url?.let { remember(it) { ImageRequest.Builder(context).data(it).build() } }, modifier, shape, icon)
}

@Composable
private fun Picture(request: ImageRequest?, modifier: Modifier, shape: Shape, icon: ImageVector = Icons.Music) {
    Box(modifier.aspectRatio(1f).clip(shape).ground(Role.RAISED), Alignment.Center) {
        if (request == null) {
            Glyph(icon, Role.MUTED, size = 24.dp)
        } else {
            AsyncImage(request, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        }
    }
}
