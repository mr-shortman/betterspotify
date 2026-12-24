package app.homejam.ui

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.homejam.R
import app.homejam.net.PlayerContext
import app.homejam.net.Track
import app.homejam.offline.OfflineSource
import app.homejam.player.PlayerRole

/**
 * One track in a list. A tap plays the list from here; holding it, or the button, opens the menu. Swiped to the right it joins
 * the queue, to the left it is liked.
 */
@Composable
fun TrackRow(
    track: Track,
    modifier: Modifier = Modifier,
    /** Instead of the cover, for albums. */
    number: Int? = null,
    /** Only for tracks of a playlist. */
    remove: (() -> Unit)? = null,
    /** Before the name of the artist. */
    mark: (@Composable () -> Unit)? = null,
    /** Instead of the duration, for example to move it in its list. */
    trailing: (@Composable () -> Unit)? = null,
    play: () -> Unit,
) {
    val account = LocalAccount.current
    val ui = LocalUi.current
    val player = account.player
    val current = player.current?.id == track.id
    val here = account.downloads.has(track)
    val playable = track.isReady && (account.connectivity.online || here)
    val liked = account.isLiked(track)
    val queue = SwipeAction(Icons.ListEnd, text(R.string.track_queue)) { account.addToQueue(listOf(track)) }
    val like = SwipeAction(if (liked) Icons.Heart else Icons.HeartFilled, text(if (liked) R.string.track_unlike else R.string.track_like)) {
        account.toggleLike(track)
    }
    val menu = { ui.menu = TrackMenu(track, remove) }
    SwipeRow(queue.takeIf { playable }, like.takeIf { account.connectivity.online }, modifier) {
        Row(
            Modifier.fillMaxWidth().clip(Shapes.card)
                .tap(onLongClick = menu) { if (playable) if (current) account.sync.toggle() else play() }
                .heightIn(min = 60.dp).padding(start = 16.dp, end = 4.dp),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            val fade = Modifier.alpha(if (playable) 1f else 0.45f)
            if (number == null) {
                Box(fade.size(48.dp), Alignment.Center) {
                    Cover(track)
                    if (current) {
                        Spacer(Modifier.size(48.dp).clip(Shapes.small).drawBehind { drawRect(Color.Black.copy(alpha = 0.5f)) })
                        PlayingBars(player.isPlaying, Color.White)
                    }
                }
            } else {
                Box(fade.size(28.dp, 48.dp), Alignment.Center) {
                    if (current) PlayingBars(player.isPlaying) else Label("$number", style = Type.second.tabular, role = Role.MUTED)
                }
            }
            Column(fade.weight(1f)) {
                Label(track.title, style = Type.title, role = if (current) Role.ACCENT else Role.TEXT, lines = 1)
                Row(Modifier, Arrangement.spacedBy(5.dp), Alignment.CenterVertically) {
                    if (here) Glyph(Icons.CircleArrowDown, Role.ACCENT, size = 14.dp, label = text(R.string.downloaded))
                    if (track.private && !account.isBorrowed(track)) PrivateMark()
                    mark?.invoke()
                    val second = when {
                        track.isReady -> track.artist.name
                        track.status == "failed" -> text(R.string.track_failed)
                        else -> text(R.string.track_loading)
                    }
                    Label(second, style = Type.second, role = Role.MUTED, lines = 1)
                }
            }
            if (liked) Glyph(Icons.HeartFilled, Role.ACCENT, size = 15.dp, label = text(R.string.liked))
            if (track.durationS != null && trailing == null) Label(duration(track.durationMs), style = Type.second.tabular, role = Role.MUTED)
            trailing?.invoke()
            IconButton(Icons.EllipsisVertical, text(R.string.more), menu, size = 44.dp, glyph = 20.dp, role = Role.MUTED)
        }
    }
}

/** Small lock at a private track or import. */
@Composable
fun PrivateMark() = Glyph(Icons.Lock, Role.MUTED, size = 13.dp, label = text(R.string.track_private))

/** Moves while the current track plays, stands still when it is paused. */
@Composable
fun PlayingBars(playing: Boolean, color: Color? = null) {
    val colors = LocalColors.current
    val label = text(if (playing) R.string.is_playing else R.string.is_paused)
    val moves = playing && !LocalCalm.current
    val heights: List<State<Float>> = if (!moves) emptyList() else {
        val transition = rememberInfiniteTransition(label = "bars")
        listOf(430, 340, 510).map { ms ->
            transition.animateFloat(0.25f, 1f, infiniteRepeatable(tween(ms, easing = LinearEasing), RepeatMode.Reverse), "bar")
        }
    }
    Spacer(
        Modifier.size(15.dp, 16.dp).semantics { contentDescription = label }.drawBehind {
            val width = 3.dp.toPx()
            for (bar in 0..2) {
                val height = size.height * (heights.getOrNull(bar)?.value ?: STILL[bar])
                drawRoundRect(
                    color ?: colors[Role.ACCENT], Offset(bar * 2 * width, size.height - height), Size(width, height),
                    CornerRadius(width / 2),
                )
            }
        },
    )
}

private val STILL = listOf(0.4f, 0.7f, 0.5f)

/** Head of a page with tracks: cover, name and buttons, on the color of the music. */
@Composable
fun ListHead(
    title: String,
    /** null: how many there are says nothing. */
    tracks: List<Track>?,
    modifier: Modifier = Modifier,
    kind: String? = null,
    second: (@Composable () -> Unit)? = null,
    note: String = "",
    picture: @Composable (Modifier) -> Unit,
    actions: @Composable () -> Unit,
) = Column(modifier.padding(horizontal = 16.dp).fillMaxWidth().hero().padding(16.dp), Arrangement.spacedBy(16.dp)) {
    Row(Modifier, Arrangement.spacedBy(16.dp), Alignment.Bottom) {
        picture(Modifier.size(124.dp))
        Column(Modifier.weight(1f), Arrangement.spacedBy(4.dp)) {
            if (kind != null) Label(kind, Modifier.alpha(0.85f), Type.second, lines = 1)
            Heading(title, style = Type.large, lines = 3)
            second?.invoke()
            if (tracks != null) {
                val songs = plural(R.plurals.tracks, tracks.size)
                Label("$songs · ${longDuration(tracks.sumOf { it.durationS ?: 0 })}", Modifier.alpha(0.85f), Type.second)
            }
        }
    }
    if (note.isNotEmpty()) Label(note, Modifier.alpha(0.85f), Type.second, lines = 4)
    Row(Modifier, Arrangement.spacedBy(10.dp), Alignment.CenterVertically) { actions() }
}

/** Play, or pause what plays from here, and the shuffle switch of the player. */
@Composable
fun PlayButtons(tracks: List<Track>, context: PlayerContext) {
    val account = LocalAccount.current
    val player = account.player
    if (player.role == PlayerRole.PARTY) {
        MainButton(text(R.string.party_add), { account.sync.addToQueue(tracks) }, icon = Icons.Plus, enabled = tracks.isNotEmpty())
        return
    }
    val same = player.current != null && player.context == context && (context.id != null || context.type == "liked")
    val plays = same && player.isPlaying
    MainButton(
        text(if (plays) R.string.pause else R.string.play),
        { if (same) account.sync.toggle() else account.sync.playContext(tracks, 0, context) },
        icon = if (plays) Icons.PauseFilled else Icons.PlayFilled,
        enabled = tracks.any(account.sync::isPlayable),
    )
    // The same switch as in the player: it never starts or changes the track.
    IconButton(
        Icons.Shuffle, text(R.string.shuffle), { account.sync.setShuffle(!player.shuffle) }, ground = Role.RAISED,
        active = player.shuffle, enabled = player.current != null,
    )
}

/** Keeps a list on the device. */
@Composable
fun DownloadButton(source: OfflineSource) {
    val account = LocalAccount.current
    val ui = LocalUi.current
    val downloads = account.downloads
    val progress = downloads.progress(source.key)
    if (progress != null && !progress.complete) {
        Box(
            Modifier.size(46.dp).clip(Shapes.round).ground(Role.RAISED, Shapes.round)
                .tap { ui.askToRemoveDownload(source.key) }.semantics { contentDescription = "${progress.done} / ${progress.total}" },
            Alignment.Center,
        ) { Ring(progress.done.toFloat() / progress.total, 22.dp) }
        return
    }
    val done = progress != null
    IconButton(
        if (done) Icons.Check else Icons.ArrowDownToLine, text(if (done) R.string.downloaded else R.string.download),
        {
            if (done) ui.askToRemoveDownload(source.key) else {
                ui.askForNotifications()
                downloads.add(source)
                if (downloads.waitsForWifi) account.say(R.string.download_waits, source.name)
            }
        },
        ground = Role.RAISED, active = done, enabled = done || (account.connectivity.online && source.tracks.isNotEmpty()),
    )
}

/** Round like the cover at the top; below it the corners would cut off the text. */
private val TILE = RoundedCornerShape(16.dp, 16.dp, 4.dp, 4.dp)

/** Cover with two lines below it. */
@Composable
fun Tile(title: String, second: String?, modifier: Modifier = Modifier, round: Boolean = false, private: Boolean = false, onLongClick: (() -> Unit)? = null, onClick: () -> Unit, picture: @Composable (Modifier) -> Unit) =
    Column(modifier.clip(TILE).tap(onLongClick = onLongClick, onClick = onClick).padding(bottom = 4.dp)) {
        val align = if (round) TextAlign.Center else null
        picture(Modifier.fillMaxWidth())
        Label(title, Modifier.fillMaxWidth().padding(top = 8.dp), Type.title, lines = 1, align = align)
        if (second != null) {
            Row(Modifier, Arrangement.spacedBy(5.dp), Alignment.CenterVertically) {
                if (private) PrivateMark()
                Label(second, Modifier.weight(1f), Type.second, Role.MUTED, lines = 1, align = align)
            }
        }
    }

/** A line with a picture, for everything that is no track. */
@Composable
fun ResultRow(
    title: String,
    second: String?,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    onLongClick: (() -> Unit)? = null,
    onClick: (() -> Unit)? = null,
    trailing: @Composable () -> Unit = {},
    picture: @Composable (Modifier) -> Unit,
) = Row(
    modifier.fillMaxWidth().alpha(if (enabled) 1f else 0.45f).clip(Shapes.card)
        .then(if (onClick == null) Modifier else Modifier.tap(enabled, onLongClick, onClick))
        .heightIn(min = 60.dp).padding(start = 16.dp, end = 8.dp),
    Arrangement.spacedBy(12.dp),
    Alignment.CenterVertically,
) {
    picture(Modifier.size(48.dp))
    Column(Modifier.weight(1f)) {
        Label(title, style = Type.title, lines = 1)
        if (!second.isNullOrEmpty()) Label(second, style = Type.second, role = Role.MUTED, lines = 1)
    }
    trailing()
}
