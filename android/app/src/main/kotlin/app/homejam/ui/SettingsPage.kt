package app.homejam.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.text.format.Formatter
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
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
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import app.homejam.App
import app.homejam.BuildConfig
import app.homejam.R
import app.homejam.offline.DownloadStatus
import app.homejam.offline.Downloads
import app.homejam.offline.OfflineSource
import kotlin.math.roundToInt
import kotlinx.coroutines.launch
import kotlinx.serialization.json.put

private enum class SettingsDialog { LOG_OUT, SERVER, CLEAR, PARTY, RADIO }

private val COLOR_NAMES = mapOf(
    "cover" to R.string.color_cover, "ocean" to R.string.color_ocean, "honey" to R.string.color_honey, "coral" to R.string.color_coral,
    "fir" to R.string.color_fir, "lilac" to R.string.color_lilac, "graphite" to R.string.color_graphite,
)

@Composable
fun SettingsPage() {
    val account = LocalAccount.current
    val ui = LocalUi.current
    val app = LocalContext.current.applicationContext as App
    val me = account.me
    val online = account.connectivity.online
    var dialog by remember { mutableStateOf<SettingsDialog?>(null) }
    val sources = account.downloads.plan?.sources.orEmpty()

    ListPage(text(R.string.settings), plain = true) {
        item("appearance") {
            Group(R.string.appearance) {
                Row(Modifier, Arrangement.spacedBy(8.dp)) {
                    for ((value, label) in listOf("system" to R.string.theme_system, "dark" to R.string.theme_dark, "light" to R.string.theme_light)) {
                        Chip(text(label), me.theme == value, { account.change(me.copy(theme = value)) { put("theme", value) } })
                    }
                }
                Label(text(R.string.color), style = Type.second, role = Role.MUTED)
                Row(Modifier.horizontalScroll(rememberScrollState()), Arrangement.spacedBy(10.dp)) {
                    for (value in Palette.SETTINGS) {
                        Swatch(value, me.color == value) { account.change(me.copy(color = value)) { put("color", value) } }
                    }
                }
            }
        }
        item("playback") {
            Group(R.string.playback) {
                SwitchRow(text(R.string.normalize), me.normalizeVolume, { on ->
                    account.change(me.copy(normalizeVolume = on)) { put("normalize_volume", on) }
                }, note = text(R.string.normalize_note), enabled = online)
                CrossfadeSetting(me.crossfadeS, text(R.string.crossfade_note), { seconds ->
                    account.change(me.copy(crossfadeS = seconds)) { put("crossfade_s", seconds) }
                }, enabled = online)
                SmartShuffleSetting(me.smartShuffleEvery) { every ->
                    account.change(me.copy(smartShuffleEvery = every)) { put("smart_shuffle_every", every) }
                }
            }
        }
        item("radio") {
            Group(R.string.radio) {
                SwitchRow(text(R.string.radio_list), me.showRadios, { on ->
                    account.change(me.copy(showRadios = on)) { put("show_radios", on) }
                }, note = text(R.string.radio_list_note), enabled = online)
                Label(text(R.string.radio_memory_note), style = Type.second, role = Role.MUTED)
                QuietButton(
                    text(R.string.radio_forget), { dialog = SettingsDialog.RADIO }, Modifier.fillMaxWidth(), Icons.Trash2, online, danger = true,
                )
            }
        }
        item("offline") {
            Group(R.string.offline) {
                val on = account.connectivity.offlineMode || account.goesOffline
                SwitchRow(text(R.string.offline_mode), on, {
                    if (it && account.party.party != null) dialog = SettingsDialog.PARTY else account.setOfflineMode(it)
                }, note = text(R.string.offline_mode_note), enabled = !account.goesOffline)
                SwitchRow(text(R.string.wifi_only), account.settings.wifiOnly, {
                    account.settings.changeWifiOnly(it)
                    account.downloads.networkChosen()
                }, note = text(R.string.wifi_only_note))
            }
        }
        item("place") { Group(R.string.storage_place) { StoragePlace(account.downloads) } }
        item("downloads") { PartTitle(text(R.string.downloads_here)) }
        if (sources.isEmpty()) {
            item("no-downloads") { Label(text(R.string.downloads_none), Modifier.padding(horizontal = 16.dp), Type.second, Role.MUTED) }
        } else {
            item("space") {
                val status = when (account.downloads.status) {
                    DownloadStatus.SYNCING -> text(R.string.downloads_syncing)
                    DownloadStatus.PAUSED -> text(R.string.downloads_paused)
                    DownloadStatus.WIFI -> text(R.string.downloads_wifi)
                    DownloadStatus.FULL -> text(R.string.downloads_full)
                    DownloadStatus.MOVING -> text(R.string.downloads_moving)
                    // `StoragePlace` says it.
                    DownloadStatus.UNREACHABLE -> null
                    DownloadStatus.IDLE -> null
                }
                val size = Formatter.formatShortFileSize(app, account.downloads.stored.values.sum())
                Label(
                    listOfNotNull(text(R.string.downloads_space, size), status).joinToString(" · "), Modifier.padding(horizontal = 16.dp),
                    Type.second, if (account.downloads.status == DownloadStatus.FULL) Role.DANGER else Role.MUTED,
                )
            }
            items(sources.sortedBy(OfflineSource::isSingle), OfflineSource::key) { DownloadRow(it, Modifier.animateItem()) }
            item("clear") {
                QuietButton(text(R.string.downloads_clear), { dialog = SettingsDialog.CLEAR }, Modifier.padding(16.dp), Icons.Trash2, danger = true)
            }
        }
        item("device") { Group(R.string.device_name) { DeviceName() } }
        item("account") {
            Group(R.string.account) {
                Fact(text(R.string.username), me.username)
                Fact(text(R.string.server), account.settings.server.orEmpty().substringAfter("://"))
                QuietButton(text(R.string.open_web_app), { ui.browse(account.settings.server.orEmpty()) }, Modifier.fillMaxWidth(), Icons.Globe)
                Label(text(R.string.web_app_note), style = Type.second, role = Role.MUTED)
                QuietButton(text(R.string.change_server), { dialog = SettingsDialog.SERVER }, Modifier.fillMaxWidth(), enabled = online)
                QuietButton(text(R.string.log_out), { dialog = SettingsDialog.LOG_OUT }, Modifier.fillMaxWidth(), Icons.LogOut, online, danger = true)
            }
        }
        item("version") {
            Group(R.string.app) {
                Fact(text(R.string.version), BuildConfig.VERSION_NAME)
                val offer = app.update.offer
                if (offer != null) UpdateOffer(app.update, offer) else UpdateCheck(app.update)
            }
        }
    }

    val close = { dialog = null }
    when (dialog) {
        SettingsDialog.LOG_OUT -> Confirm(text(R.string.log_out_title), text(R.string.log_out_text), text(R.string.log_out), close, danger = true) {
            app.scope.launch { app.logOut() }
        }
        SettingsDialog.SERVER -> Confirm(text(R.string.change_server_title), text(R.string.change_server_text), text(R.string.change_server), close) {
            app.scope.launch { app.changeServer() }
        }
        SettingsDialog.CLEAR -> Confirm(
            text(R.string.downloads_clear_title), text(R.string.remove_download_text), text(R.string.remove), close, danger = true,
        ) { account.downloads.removeAll() }
        SettingsDialog.PARTY -> Confirm(text(R.string.offline_party_title), text(R.string.offline_party_text), text(R.string.offline_party_do), close) {
            account.setOfflineMode(true)
        }
        SettingsDialog.RADIO -> Confirm(
            text(R.string.radio_forget_title), text(R.string.radio_forget_text), text(R.string.delete), close, danger = true,
        ) {
            account.attempt {
                account.api.send("DELETE", "/api/radio/feedback")
                account.say(R.string.radio_forgotten)
                account.live.bump("radio")
            }
        }
        null -> Unit
    }
}

@Composable
private fun Group(title: Int, content: @Composable ColumnScope.() -> Unit) {
    PartTitle(text(title))
    Column(
        Modifier.padding(horizontal = 16.dp).fillMaxWidth().ground(Role.SURFACE, Shapes.large).padding(16.dp),
        Arrangement.spacedBy(12.dp), content = content,
    )
}

@Composable
private fun Fact(name: String, value: String) = Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(16.dp)) {
    Label(name, Modifier.weight(1f), role = Role.MUTED)
    Label(value, style = Type.title, lines = 1)
}

@Composable
private fun Swatch(setting: String, chosen: Boolean, onClick: () -> Unit) {
    val name = text(COLOR_NAMES.getValue(setting))
    val cover = LocalAccount.current.player.current?.coverColor
    val color = Palette.of(setting, cover, true)[Role.ACCENT]
    val end = Palette.of(setting, cover, true)[Role.HERO]
    Column(
        Modifier.clip(Shapes.card).tap(onClick = onClick).padding(6.dp).semantics { contentDescription = name },
        Arrangement.spacedBy(6.dp),
        Alignment.CenterHorizontally,
    ) {
        Box(
            Modifier.size(48.dp).clip(Shapes.round).drawBehind {
                drawRect(androidx.compose.ui.graphics.Brush.linearGradient(listOf(color, end)))
            },
            Alignment.Center,
        ) { if (chosen) Box(Modifier.size(28.dp).ground(Role.CANVAS, Shapes.round), Alignment.Center) { Glyph(Icons.Check, Role.TEXT, size = 18.dp) } }
        Label(name, style = Type.small, role = if (chosen) Role.TEXT else Role.MUTED)
    }
}

/** For the own music in the settings, for a party in its panel. 0 is off. */
@Composable
fun CrossfadeSetting(seconds: Int, note: String, onSet: (Int) -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) = Column(modifier) {
    SwitchRow(text(R.string.crossfade), seconds > 0, { onSet(if (it) 5 else 0) }, note = note, enabled = enabled)
    if (seconds > 0) {
        SettledSlider(
            seconds.toFloat(), text(R.string.crossfade_length), 1f..12f, steps = 10,
            text = { Label("${it.toInt()} s", Modifier.widthIn(min = 36.dp), Type.second.tabular) },
        ) { onSet(it.toInt()) }
    }
}

/** How many songs of the list come between two suggestions. */
@Composable
private fun SmartShuffleSetting(every: Int, onSet: (Int) -> Unit) = Column {
    Label(text(R.string.shuffle_smart), style = Type.title)
    Label(text(R.string.smart_every_note), style = Type.second, role = Role.MUTED)
    SettledSlider(
        every.toFloat(), text(R.string.smart_every), 1f..10f, steps = 8,
        text = { Label(plural(R.plurals.smart_every_songs, it.roundToInt()), Modifier.widthIn(min = 112.dp), Type.second.tabular) },
    ) { onSet(it.roundToInt()) }
}

/** The picker of the system, without the clouds: songs must be readable without a connection. */
private class PickFolder : ActivityResultContracts.OpenDocumentTree() {
    override fun createIntent(context: Context, input: Uri?): Intent =
        super.createIntent(context, input).putExtra(Intent.EXTRA_LOCAL_ONLY, true)
}

@Composable
private fun StoragePlace(downloads: Downloads) {
    val scope = rememberCoroutineScope()
    var failed by remember { mutableStateOf(false) }
    val picker = rememberLauncherForActivityResult(PickFolder()) { picked ->
        if (picked != null) scope.launch { failed = !downloads.useFolder(picked) }
    }
    // The card may be back.
    LaunchedEffect(Unit) { downloads.lookAgain() }
    Label(downloads.folder ?: text(R.string.storage_app), style = Type.title)
    if (downloads.status == DownloadStatus.UNREACHABLE) Label(text(R.string.storage_unreachable), style = Type.second, role = Role.DANGER)
    if (failed) Label(text(R.string.storage_failed), style = Type.second, role = Role.DANGER)
    QuietButton(text(R.string.storage_choose), {
        failed = try {
            picker.launch(null)
            false
        } catch (_: ActivityNotFoundException) {
            true
        }
    }, Modifier.fillMaxWidth())
    if (downloads.folder != null) {
        QuietButton(text(R.string.storage_use_app), { scope.launch { downloads.useApp() } }, Modifier.fillMaxWidth())
    }
    Label(text(R.string.storage_note), style = Type.second, role = Role.MUTED)
}

@Composable
private fun DeviceName() {
    val account = LocalAccount.current
    val focus = LocalFocusManager.current
    var name by remember { mutableStateOf(account.settings.deviceName) }
    val changed = name.trim() != account.settings.deviceName
    fun save() {
        account.rename(name)
        name = account.settings.deviceName
        focus.clearFocus()
    }
    Field(name, { name = it }, text(R.string.device_name), keyboard = KeyboardOptions(imeAction = ImeAction.Done), onDone = { save() }) {
        if (changed) IconButton(Icons.Check, text(R.string.save), ::save, role = Role.ACCENT)
    }
    Label(text(R.string.device_name_note), style = Type.second, role = Role.MUTED)
}

/** One download; swiped away it is deleted from this device. */
@Composable
private fun DownloadRow(source: OfflineSource, modifier: Modifier) {
    val account = LocalAccount.current
    val ui = LocalUi.current
    val progress = account.downloads.progress(source.key)
    val remove = SwipeAction(Icons.Trash2, text(R.string.remove_download), danger = true, dismisses = true) { account.downloads.remove(source.key) }
    val id = source.key.substringAfter(':').toLongOrNull()
    val route = when (source.key.substringBefore(':')) {
        "liked" -> Route.Liked
        "playlist" -> id?.let(Route::Playlist)
        "album" -> id?.let(Route::Album)
        else -> null
    }
    SwipeRow(remove, remove, modifier) {
        ResultRow(
            if (source.key == OfflineSource.LIKED) text(R.string.liked_songs) else source.name,
            if (source.isSingle) source.tracks.firstOrNull()?.artist?.name else progress?.let { "${it.done} / ${it.total}" },
            onClick = route?.let { { ui.open(it) } },
            trailing = {
                if (progress?.complete == false) Ring(progress.done.toFloat() / progress.total, 22.dp) else Glyph(Icons.Check, Role.ACCENT)
                Spacer(Modifier.size(8.dp))
            },
        ) {
            val playlist = source.playlist
            if (playlist != null) PlaylistCover(playlist, it) else Cover(source.tracks.firstOrNull { track -> track.cover != null }, it)
        }
    }
}
