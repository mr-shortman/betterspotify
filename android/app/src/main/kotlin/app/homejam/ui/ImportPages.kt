package app.homejam.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import app.homejam.R
import app.homejam.errorText
import app.homejam.net.Job
import app.homejam.net.JobDetail
import app.homejam.net.JobItem
import app.homejam.net.YtMusicAlbum
import app.homejam.net.YtMusicArtist
import app.homejam.net.escaped
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive

/** Running and finished imports; a finished one is swiped away into the archive. */
@Composable
fun ImportsPage() = Loaded<List<Job>>("/api/import/jobs", "jobs", "library") { jobs ->
    val account = LocalAccount.current
    val ui = LocalUi.current
    var gone by remember(jobs) { mutableStateOf(emptySet<Long>()) }
    ListPage(text(R.string.imports), plain = true) {
        if (jobs.isEmpty()) {
            item("empty") { Notice(Icons.ArrowDownToLine, text(R.string.imports_empty), text(R.string.imports_empty_note)) }
        }
        items(jobs.filter { it.id !in gone }, Job::id) { job ->
            val archive = SwipeAction(Icons.Check, text(R.string.archive), dismisses = true) {
                gone = gone + job.id
                account.attempt(undo = { gone = gone - job.id }) {
                    account.api.send("POST", "/api/import/jobs/${job.id}/archive")
                    account.live.bump("jobs")
                }
            }.takeIf { !job.isActive }
            SwipeRow(archive, archive, Modifier.animateItem()) {
                Column(
                    Modifier.padding(horizontal = 16.dp, vertical = 5.dp).fillMaxWidth().clip(Shapes.card).ground(Role.SURFACE)
                        .tap { ui.open(Route.Import(job.id)) }.padding(16.dp),
                    Arrangement.spacedBy(8.dp),
                ) {
                    Row(Modifier, Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
                        Label(job.title, Modifier.weight(1f, fill = false), Type.title, lines = 1)
                        if (job.private) PrivateMark()
                    }
                    if (job.isActive) Bar((job.done + job.failed + job.skipped).toFloat() / maxOf(1, job.total))
                    val failed = job.unresolved > 0
                    Label(
                        if (failed) text(R.string.import_failed, job.unresolved) else text(R.string.import_done, job.done, job.total),
                        style = Type.second.tabular, role = if (failed) Role.DANGER else Role.MUTED,
                    )
                }
            }
        }
        item("web") {
            QuietButton(
                text(R.string.imports_web), { ui.browse("${account.settings.server}/import") },
                Modifier.padding(16.dp).fillMaxWidth(), Icons.Globe, account.connectivity.online,
            )
        }
    }
}

@Composable
private fun Bar(share: Float) {
    val colors = LocalColors.current
    Spacer(Modifier.fillMaxWidth().height(5.dp).drawBehind {
        val round = CornerRadius(size.height)
        drawRoundRect(colors[Role.HOVER], cornerRadius = round)
        drawRoundRect(colors[Role.ACCENT], size = Size(size.width * share.coerceIn(0f, 1f), size.height), cornerRadius = round)
    })
}

@Composable
fun ImportPage(id: Long) = Loaded<JobDetail>("/api/import/jobs/$id", "jobs", "library") { job ->
    val account = LocalAccount.current
    val ui = LocalUi.current
    fun post(action: String) {
        account.attempt {
            account.api.send("POST", "/api/import/jobs/$id/$action")
            account.live.bump("jobs")
        }
    }
    ListPage(job.title, plain = true) {
        item("actions") {
            Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), Arrangement.spacedBy(10.dp)) {
                if (job.playlistId != null) QuietButton(text(R.string.open_playlist), { ui.open(Route.Playlist(job.playlistId)) }, icon = Icons.ListMusic)
                if (job.unresolved > 0 && !job.isActive) QuietButton(text(R.string.again), { post("retry") }, icon = Icons.RotateCw)
                if (job.isActive) QuietButton(text(R.string.stop), { post("cancel") }, icon = Icons.X)
            }
        }
        items(job.items, JobItem::id) { item ->
            Row(
                Modifier.fillMaxWidth().heightIn(min = 54.dp).padding(horizontal = 16.dp, vertical = 6.dp),
                Arrangement.spacedBy(12.dp),
                Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Label(item.title, style = Type.title, lines = 1)
                    item.errorCode?.let { Label(LocalContext.current.errorText(it), style = Type.second, role = Role.DANGER) }
                }
                Box(Modifier.size(24.dp), Alignment.Center) { ItemState(item) }
            }
        }
    }
}

@Composable
private fun ItemState(item: JobItem) = when (item.status) {
    "done", "reused" -> Glyph(Icons.Check, Role.ACCENT)
    "failed" -> Glyph(Icons.TriangleAlert, Role.DANGER)
    "skipped" -> Glyph(Icons.Minus, Role.MUTED)
    "downloading", "processing" -> Ring((item.progress / 100).toFloat().coerceIn(0f, 1f), 22.dp)
    else -> Glyph(Icons.Clock, Role.MUTED)
}

// --- YouTube Music --------------------------------------------------------------------------------------------

@Composable
fun MusicAlbumPage(id: String) = Loaded<YtMusicAlbum>("/api/ytmusic/albums/${escaped(id)}", "library") { album ->
    val account = LocalAccount.current
    var requested by remember { mutableStateOf(false) }
    val complete = album.tracks.all { it.existingTrackId != null || it.youtubeId == null }
    ListPage(album.title) {
        item("head") {
            Column(Modifier.padding(horizontal = 16.dp).fillMaxWidth().hero().padding(16.dp), Arrangement.spacedBy(16.dp)) {
                Row(Modifier, Arrangement.spacedBy(16.dp), Alignment.Bottom) {
                    Remote(album.thumbnailUrl, Modifier.size(124.dp), Shapes.card)
                    Column(Modifier.weight(1f), Arrangement.spacedBy(4.dp)) {
                        Label("YouTube Music", style = Type.second)
                        Heading(album.title, style = Type.large, lines = 3)
                        Label((album.artists + listOfNotNull(album.year?.toString())).joinToString(" · "), style = Type.second)
                    }
                }
                MainButton(text(if (complete) R.string.in_library else R.string.import_album), {
                    requested = true
                    account.import("/api/ytmusic/albums/${escaped(id)}/import", album.title, { requested = false })
                }, icon = if (complete) Icons.Check else Icons.ArrowDownToLine, enabled = !requested && !complete && account.connectivity.online)
                if (!complete) PrivateSwitch()
            }
        }
        itemsIndexed(album.tracks) { index, song -> MusicTrackRow(song, index + 1) }
    }
}

/** Everything an artist has released: tap a cover to look into it, the box to take it along. */
@Composable
fun MusicArtistPage(id: String) = Loaded<YtMusicArtist>("/api/ytmusic/artists/${escaped(id)}", "library") { artist ->
    val account = LocalAccount.current
    val ui = LocalUi.current
    /** null: the user changed nothing yet. */
    var choice by remember(id) { mutableStateOf<Set<String>?>(null) }
    val missing = artist.missing
    val chosen = choice?.intersect(missing.toSet()) ?: artist.preselected
    var busy by remember { mutableStateOf(false) }
    /** What the last import took, so that it is not started twice. */
    var imported by remember { mutableStateOf<Set<String>?>(null) }
    fun import() {
        val taken = chosen
        busy = true
        imported = taken
        account.import("/api/ytmusic/artists/${escaped(id)}/import", artist.name, { imported = null }) {
            put("album_ids", JsonArray(taken.map(::JsonPrimitive)))
        }.invokeOnCompletion { busy = false }
    }
    ListPage(artist.name) {
        item("head") {
            Column(Modifier.padding(horizontal = 16.dp).fillMaxWidth().hero().padding(16.dp), Arrangement.spacedBy(14.dp)) {
                Column {
                    Label("YouTube Music", style = Type.second)
                    Heading(artist.name, style = Type.page, lines = 3)
                }
                if (artist.truncated) Label(plural(R.plurals.import_truncated, artist.releases.size), style = Type.second)
                if (artist.isComplete) {
                    Row(Modifier, Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                        Glyph(Icons.Check, Role.ACCENT)
                        Label(text(R.string.artist_complete), style = Type.title)
                    }
                    return@Column
                }
                Row(Modifier, Arrangement.spacedBy(10.dp)) {
                    MainButton(
                        text(R.string.import_count, chosen.size), ::import, icon = Icons.ArrowDownToLine, busy = busy,
                        enabled = chosen.isNotEmpty() && chosen.size <= artist.maxImportReleases && chosen != imported && account.connectivity.online,
                    )
                    QuietButton(text(if (chosen.isEmpty()) R.string.all else R.string.none), {
                        choice = if (chosen.isEmpty()) artist.preselected else emptySet()
                    })
                }
                PrivateSwitch()
                Label(text(if (busy) R.string.import_collecting else R.string.import_artist_note), style = Type.second)
                if (missing.size > artist.maxImportReleases) Label(plural(R.plurals.import_limit, artist.maxImportReleases), style = Type.second)
            }
        }
        items(artist.releases, { it.browseId }) { release ->
            val on = release.browseId in chosen
            ResultRow(
                release.title, listOfNotNull(kindName(release.kind), release.year?.toString(), importedText(release.imported)).joinToString(" · "),
                onClick = { ui.open(Route.MusicAlbum(release.browseId)) },
                trailing = {
                    if (release.isImported) {
                        Box(Modifier.size(46.dp), Alignment.Center) { Glyph(Icons.Check, Role.ACCENT) }
                    } else {
                        IconButton(
                            if (on) Icons.SquareCheck else Icons.Square, release.title,
                            { choice = if (on) chosen - release.browseId else chosen + release.browseId }, role = if (on) Role.ACCENT else Role.MUTED,
                        )
                    }
                },
            ) { Remote(release.thumbnailUrl, it) }
        }
    }
}

@Composable
private fun importedText(imported: String?): String? = when (imported) {
    "all" -> text(R.string.in_library)
    "some" -> text(R.string.partly_in_library)
    else -> null
}
