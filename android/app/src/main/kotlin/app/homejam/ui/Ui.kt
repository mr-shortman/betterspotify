package app.homejam.ui

import android.content.res.Resources
import androidx.annotation.PluralsRes
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.homejam.Account
import app.homejam.R
import app.homejam.net.Album
import app.homejam.net.Track
import kotlinx.serialization.Serializable

/** The pages. */
@Serializable
sealed interface Route {
    @Serializable
    data object Home : Route

    @Serializable
    data object Library : Route

    /** [text] is what something else wants to be searched for, for example a shared link. */
    @Serializable
    data class Search(val text: String? = null) : Route

    @Serializable
    data object Liked : Route

    @Serializable
    data class Playlist(val id: Long) : Route

    @Serializable
    data class Album(val id: Long) : Route

    @Serializable
    data class Artist(val id: Long) : Route

    @Serializable
    data class Similar(val id: Long) : Route

    /** [id] is the track it began with. */
    @Serializable
    data class Radio(val id: Long) : Route

    @Serializable
    data class MusicAlbum(val id: String) : Route

    @Serializable
    data class MusicArtist(val id: String) : Route

    @Serializable
    data object Imports : Route

    @Serializable
    data class Import(val id: Long) : Route

    @Serializable
    data object Settings : Route
}

class TrackMenu(val track: Track, val remove: (() -> Unit)? = null)

/** Whose cover the user changes: of one song, or with [album] of all its songs. */
class CoverChange(val track: Track, val album: Album? = null)

/** What comes from the bottom edge above everything else. */
enum class Panel { QUEUE, DEVICES }

/** What the parts of the window want of each other. */
@Stable
class Ui(
    val player: PlayerSheet,
    private val navigate: (Route) -> Unit,
    val back: () -> Unit,
    /** In the browser. */
    val browse: (String) -> Unit,
    val askForNotifications: () -> Unit,
) {
    var panel by mutableStateOf<Panel?>(null)
    var menu by mutableStateOf<TrackMenu?>(null)

    /** Whose playlists, details, sharing or deletion the user asked for. */
    var playlistsOf by mutableStateOf<Track?>(null)
    var edits by mutableStateOf<Track?>(null)
    var shares by mutableStateOf<Track?>(null)
    var deletes by mutableStateOf<Track?>(null)
    var changesCover by mutableStateOf<CoverChange?>(null)
    var ringtoneOf by mutableStateOf<Track?>(null)
    var removesDownload by mutableStateOf<String?>(null)
        private set

    fun askToRemoveDownload(key: String?) {
        removesDownload = key
    }

    fun open(route: Route) {
        panel = null
        menu = null
        player.collapse()
        navigate(route)
    }
}

val LocalUi = staticCompositionLocalOf<Ui> { error("No window") }
val LocalAccount = staticCompositionLocalOf<Account> { error("Nobody is logged in") }

/** What the bars cover: pages scroll behind them. */
data class Insets(val top: Dp = 0.dp, val bottom: Dp = 0.dp)

val LocalInsets = staticCompositionLocalOf { Insets() }

@Composable
fun plural(@PluralsRes id: Int, count: Int): String = LocalResources.current.getQuantityString(id, count, count)

fun duration(ms: Long): String {
    val seconds = maxOf(0, ms) / 1000
    val hours = seconds / 3600
    val minutes = seconds / 60 % 60
    val rest = "%02d".format(seconds % 60)
    return if (hours > 0) "$hours:${"%02d".format(minutes)}:$rest" else "$minutes:$rest"
}

@Composable
fun longDuration(seconds: Int): String = LocalResources.current.longDuration(seconds)

private fun Resources.longDuration(seconds: Int): String {
    val minutes = (seconds + 30) / 60
    return if (minutes < 60) getString(R.string.minutes, minutes) else getString(R.string.hours, minutes / 60, minutes % 60)
}
