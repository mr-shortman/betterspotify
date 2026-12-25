package app.homejam.ui

import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.homejam.Account
import app.homejam.R
import app.homejam.net.PlayerContext
import app.homejam.net.Repeat
import app.homejam.net.Track
import app.homejam.player.PlayerRole
import kotlin.coroutines.cancellation.CancellationException
import kotlin.math.abs
import kotlin.math.sign
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** How far the player is open: 0 is the small one above the tabs, 1 the whole screen, and the finger can stop anywhere between. */
@Stable
class PlayerSheet(scope: CoroutineScope) {
    private val swing = Swing(scope)

    /** The way of the upper edge in px. */
    var travel = 1f
    var calm = false
    val open: Float get() = swing.value.coerceIn(0f, 1f)

    /** Not small; what is on the big one is worth drawing. */
    val shown by derivedStateOf { swing.value > 0f }

    /** The whole screen, and at rest. */
    val whole by derivedStateOf { swing.value >= 1f }

    fun expand(velocity: Float = 0f) = swing.go(1f, velocity, calm)

    fun collapse(velocity: Float = 0f) {
        if (swing.value > 0f) swing.go(0f, velocity, calm)
    }

    /** The back gesture of the system pulls it down a little. */
    fun peek(share: Float) = swing.set(1 - share * 0.2f)

    /** [up] is called when the finger goes further up than the whole screen. */
    fun drag(up: () -> Unit) = object : AxisDrag {
        private var above = 0f
        private var opens = false

        override fun start() {
            swing.hold()
            above = 0f
            opens = swing.value < 0.5f
        }

        override fun move(delta: Float) {
            val next = swing.value - delta / travel
            if (next > 1f) above -= delta
            swing.set(next.coerceIn(0f, 1f))
        }

        override fun end(velocity: Float) {
            val speed = -velocity / travel
            when {
                swing.value >= 1f && (above > travel / 10 || (above > 0 && speed > FLING)) -> up()
                speed > FLING -> expand(speed)
                speed < -FLING -> collapse(speed)
                // Whoever moves it a good part of the way means it.
                swing.value > (if (opens) ENOUGH else 1 - ENOUGH) -> expand(speed)
                else -> collapse(speed)
            }
        }
    }

    private companion object {
        /** Whole screens per second. */
        const val FLING = 0.6f
        const val ENOUGH = 0.2f
    }
}

/** The tracks before and after the current one, and the finger that changes between them. */
@Stable
private class TrackSwipe(private val swing: Swing, private val account: Account, private val haptics: HapticFeedback, private val scope: CoroutineScope) : AxisDrag {
    /** Position in the queue and track. */
    val before: Pair<Int, Track>?
        get() = account.player.run { queue.getOrNull(index - 1)?.let { index - 1 to it } }
    val after: Pair<Int, Track>?
        get() {
            val position = account.sync.nextIndex ?: return null
            return if (position == account.player.index) null else account.player.queue.getOrNull(position)?.let { position to it }
        }
    val offset: Float get() = swing.value

    /** One track further, in px. */
    var span = 1f
    var calm = false

    override fun wants(direction: Float) = (if (direction > 0) before else after) != null

    override fun start() = swing.hold()

    override fun move(delta: Float) {
        val next = swing.value + delta
        swing.set(if (next != 0f && !wants(sign(next))) next * 0.4f else next)
    }

    override fun end(velocity: Float) {
        val way = sign(swing.value)
        val along = velocity * way
        val enough = abs(swing.value) > span * 0.35f && along > -QUICK || along > QUICK
        if (way == 0f || !enough || !wants(way)) return swing.go(0f, velocity, calm)
        haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
        val old = account.player.index
        swing.go(way * span, velocity, calm, Spring.StiffnessMedium) {
            if (way > 0) account.sync.previousTrack() else account.sync.next()
            scope.launch {
                // A party answers in a moment, the own queue at once.
                repeat(30) { if (account.player.index == old) delay(50) }
                if (account.player.index == old) swing.go(0f, 0f, calm) else swing.set(0f)
            }
        }
    }

    private companion object {
        const val QUICK = 900f
    }
}

private val COVER = 44.dp
private val COVER_GAP = 10.dp

/** The player, small and large in one piece: everything between is only drawn differently. */
@Composable
fun PlayerOverlay(sheet: PlayerSheet, below: Dp, start: Dp, modifier: Modifier = Modifier) {
    val account = LocalAccount.current
    val ui = LocalUi.current
    val colors = LocalColors.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val swing = rememberSwing()
    val swipe = remember(account) { TrackSwipe(swing, account, haptics, scope) }
    val calm = LocalCalm.current

    PredictiveBackHandler(sheet.shown) { progress ->
        try {
            progress.collect { sheet.peek(it.progress) }
            sheet.collapse()
        } catch (_: CancellationException) {
            sheet.expand()
        }
    }
    BoxWithConstraints(modifier) {
        val density = LocalDensity.current
        val width = constraints.maxWidth
        val height = constraints.maxHeight
        val margin = with(density) { 12.dp.roundToPx() }
        val left = with(density) { start.roundToPx() }
        val miniWidth = minOf(width - left - 2 * margin, with(density) { 640.dp.roundToPx() })
        val miniHeight = with(density) { MINI_HEIGHT.roundToPx() }
        val miniLeft = left + (width - left - miniWidth) / 2
        val miniTop = height - with(density) { below.roundToPx() } - miniHeight
        SideEffect {
            sheet.travel = miniTop.toFloat()
            sheet.calm = calm
            swipe.span = width.toFloat()
            swipe.calm = calm
        }
        // Where the big player wants its cover.
        var root by remember { mutableStateOf<LayoutCoordinates?>(null) }
        var place by remember { mutableStateOf(Offset.Zero) }
        var coverSize by remember { mutableFloatStateOf(1f) }

        Box(
            Modifier.layout { measurable, _ ->
                val open = sheet.open
                val placeable = measurable.measure(
                    Constraints.fixed(lerp(miniWidth, width, open), lerp(miniHeight, height, open)),
                )
                layout(width, height) { placeable.place(lerp(miniLeft, 0, open), lerp(miniTop, 0, open)) }
            }.graphicsLayer {
                shape = RoundedCornerShape(lerp(MINI_HEIGHT.toPx() / 2.6f, 0f, sheet.open))
                clip = true
                shadowElevation = 14.dp.toPx()
            }.drawBehind {
                val open = sheet.open
                drawRect(
                    Brush.verticalGradient(
                        0f to lerp(colors[Role.RAISED], colors[Role.HERO], open),
                        0.55f to lerp(colors[Role.RAISED], colors[Role.HERO_END], open),
                        1f to lerp(colors[Role.RAISED], colors[Role.CANVAS], open),
                    ),
                )
            }.axisDrag(Orientation.Vertical, true, remember(sheet) { sheet.drag { ui.panel = Panel.QUEUE } }),
        ) {
            if (!sheet.whole) {
                MiniPlayer(
                    swipe,
                    Modifier.wrapContentSize(Alignment.TopStart, unbounded = true)
                        .requiredSize(with(density) { miniWidth.toDp() }, MINI_HEIGHT)
                        .graphicsLayer { alpha = (1 - sheet.open * 4).coerceIn(0f, 1f) },
                    onOpen = { sheet.expand() },
                )
            }
            if (sheet.shown) {
                FullPlayer(
                    swipe,
                    Modifier.wrapContentSize(Alignment.TopStart, unbounded = true)
                        .requiredSize(with(density) { width.toDp() }, with(density) { height.toDp() })
                        .onPlaced { root = it }
                        .graphicsLayer { alpha = ((sheet.open - 0.3f) / 0.5f).coerceIn(0f, 1f) },
                    onCover = { coordinates ->
                        val top = root ?: return@FullPlayer
                        place = top.localPositionOf(coordinates, Offset.Zero)
                        coverSize = coordinates.size.width.toFloat()
                    },
                )
            }
            val pause by animateFloatAsState(if (account.player.isPlaying) 1f else 0.92f, spring(stiffness = Spring.StiffnessLow), label = "pause")
            Covers(swipe, sheet) {
                val open = sheet.open
                val small = COVER.toPx() / size.width
                val gap = COVER_GAP.toPx()
                val scale = lerp(small, coverSize / size.width, open) * lerp(1f, pause, open)
                val rest = coverSize * (1 - pause) / 2 * open
                transformOrigin = TransformOrigin(0f, 0f)
                scaleX = scale
                scaleY = scale
                translationX = lerp(gap, place.x, open) + rest
                translationY = lerp(gap, place.y, open) + rest
                shape = RoundedCornerShape(lerp(10.dp.toPx() / small, 24.dp.toPx(), open))
                clip = true
            }
        }
    }
}

/** The cover of the current track, and once the player is open the ones next to it. */
@Composable
private fun Covers(swipe: TrackSwipe, sheet: PlayerSheet, place: androidx.compose.ui.graphics.GraphicsLayerScope.() -> Unit) {
    val player = LocalAccount.current.player
    val current = player.current ?: return
    val items = buildList {
        if (sheet.whole) swipe.before?.let { add(Triple(it.first, it.second, -1)) }
        add(Triple(player.index, current, 0))
        if (sheet.whole) swipe.after?.let { add(Triple(it.first, it.second, 1)) }
    }
    for ((position, track, side) in items) {
        // The same picture goes on when the next track becomes the current one.
        key(position, track.id) {
            Cover(
                track,
                Modifier.wrapContentSize(Alignment.TopStart, unbounded = true).requiredSize(320.dp).graphicsLayer {
                    place()
                    // The small player swipes its text only.
                    if (sheet.whole) translationX += side * swipe.span + swipe.offset
                },
                large = true, shape = androidx.compose.ui.graphics.RectangleShape,
            )
        }
    }
}

// --- small ----------------------------------------------------------------------------------------------------

@Composable
private fun MiniPlayer(swipe: TrackSwipe, modifier: Modifier, onOpen: () -> Unit) {
    val account = LocalAccount.current
    val player = account.player
    val colors = LocalColors.current
    val share = rememberShare(account)
    Row(
        modifier.drawBehind {
            val line = 2.5.dp.toPx()
            val inset = 18.dp.toPx()
            val length = size.width - 2 * inset
            val y = size.height - line
            drawRoundRect(colors[Role.HOVER], Offset(inset, y), Size(length, line), CornerRadius(line))
            drawRoundRect(colors[Role.ACCENT], Offset(inset, y), Size(length * share.value, line), CornerRadius(line))
        }.tap(onClick = onOpen).semantics { contentDescription = player.current?.title.orEmpty() },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Spacer(Modifier.size(COVER + COVER_GAP))
        Box(
            Modifier.weight(1f).fillMaxHeight().clip(androidx.compose.ui.graphics.RectangleShape)
                .axisDrag(Orientation.Horizontal, true, swipe),
        ) {
            // One track further is as wide as the text here.
            fun Modifier.at(side: Int) = graphicsLayer {
                translationX = (side * size.width) + swipe.offset * size.width / swipe.span
            }
            swipe.before?.let { (_, track) -> MiniText(track, Modifier.at(-1)) }
            player.current?.let { track -> MiniText(track, Modifier.at(0), current = true) }
            swipe.after?.let { (_, track) -> MiniText(track, Modifier.at(1)) }
        }
        PlayPause(Modifier.size(48.dp), 22.dp, Role.TEXT)
        IconButton(Icons.SkipForwardFilled, text(R.string.next), account.sync::next, glyph = 20.dp)
        Spacer(Modifier.size(6.dp))
    }
}

@Composable
private fun MiniText(track: Track, modifier: Modifier, current: Boolean = false) =
    Column(modifier.fillMaxSize().padding(horizontal = 12.dp), Arrangement.Center) {
        Label(track.title, style = Type.title.copy(fontSize = Type.second.fontSize * 1.07f), lines = 1)
        if (current) PlaceLine(track.artist.name, Type.small) else Label(track.artist.name, style = Type.small, role = Role.MUTED, lines = 1)
    }

/** The device that plays, when it is another one, or that the music waits for the network. */
@Composable
fun PlaceLine(fallback: String, style: androidx.compose.ui.text.TextStyle, align: TextAlign? = null) {
    val player = LocalAccount.current.player
    val pending = player.pendingTarget
    val target = player.target
    val special = when {
        pending != null -> text(R.string.moving_to, pending.name)
        player.waitingForNetwork -> text(R.string.waiting_for_connection)
        player.role == PlayerRole.PARTY -> text(R.string.party)
        player.role == PlayerRole.REMOTE && target != null -> target.name
        else -> null
    }
    val wide = if (align == null) Modifier else Modifier.fillMaxWidth()
    Label(special ?: fallback, wide, style = style, role = if (special == null) Role.MUTED else Role.ACCENT, lines = 1, align = align)
}

@Composable
private fun PlayPause(modifier: Modifier, glyph: Dp, role: Role) {
    val account = LocalAccount.current
    val haptics = LocalHapticFeedback.current
    val playing = account.player.isPlaying
    val label = text(if (playing) R.string.pause else R.string.play)
    Box(
        modifier.clip(Shapes.round).tap {
            haptics.performHapticFeedback(if (playing) HapticFeedbackType.ToggleOff else HapticFeedbackType.ToggleOn)
            account.sync.toggle()
        }.semantics { contentDescription = label },
        Alignment.Center,
    ) {
        AnimatedContent(playing, transitionSpec = { fadeIn(tween(120)) togetherWith fadeOut(tween(120)) }, label = "play") {
            Glyph(if (it) Icons.PauseFilled else Icons.PlayFilled, role, size = glyph)
        }
    }
}

/** How much of the track is over. It runs evenly although the position comes only twice a second. */
@Composable
private fun rememberShare(account: Account): Animatable<Float, *> {
    val player = account.player
    val shown = remember { Animatable(0f) }
    val total = maxOf(1, player.durationMs)
    val position = player.positionMs
    LaunchedEffect(position, total, player.isPlaying) {
        val share = (position.toFloat() / total).coerceIn(0f, 1f)
        val far = abs(share - shown.value) * total > 1500
        if (far || !player.isPlaying) shown.snapTo(share) else shown.animateTo(share, tween(500, easing = LinearEasing))
    }
    return shown
}

// --- large ----------------------------------------------------------------------------------------------------

@Composable
private fun FullPlayer(swipe: TrackSwipe, modifier: Modifier, onCover: (LayoutCoordinates) -> Unit) {
    val account = LocalAccount.current
    val track = account.player.current ?: return
    BoxWithConstraints(modifier.windowInsetsPadding(WindowInsets.safeDrawing)) {
        val high = maxHeight
        val wide = maxWidth
        val cover = Modifier.onPlaced(onCover).axisDrag(Orientation.Horizontal, true, swipe)
        if (wide > high) {
            Row(Modifier.fillMaxSize().padding(horizontal = 24.dp), Arrangement.spacedBy(32.dp), Alignment.CenterVertically) {
                val side = minOf(high - 48.dp, wide * 0.42f)
                Spacer(cover.size(side))
                Column(Modifier.weight(1f).widthIn(max = 560.dp), Arrangement.Center) {
                    Head(track)
                    Title(track)
                    Scrubber()
                    Controls()
                    Foot()
                }
            }
        } else {
            Column(Modifier.fillMaxSize().padding(horizontal = 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Head(track)
                Spacer(Modifier.weight(1f))
                Spacer(cover.size(minOf(wide - 56.dp, high * 0.47f, 520.dp)))
                Spacer(Modifier.weight(1.2f))
                Column(Modifier.widthIn(max = 560.dp)) {
                    Title(track)
                    Scrubber()
                    Controls()
                }
                Spacer(Modifier.weight(0.8f))
                Foot()
            }
        }
    }
}

@Composable
private fun Head(track: Track) {
    val ui = LocalUi.current
    Row(Modifier.fillMaxWidth().height(56.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        IconButton(Icons.ChevronDown, text(R.string.close), { ui.player.collapse() }, glyph = 26.dp)
        val player = LocalAccount.current.player
        Box(Modifier.weight(1f)) {
            if (player.context.type == PlayerContext.RADIO && player.role != PlayerRole.PARTY) {
                RadioLine()
            } else {
                PlaceLine(track.album?.title.orEmpty(), Type.second, TextAlign.Center)
            }
        }
        IconButton(Icons.EllipsisVertical, text(R.string.more), { ui.menu = TrackMenu(track) })
    }
}

@Composable
private fun Title(track: Track) {
    val account = LocalAccount.current
    val suggested = account.player.isSuggestion(account.player.index)
    val ui = LocalUi.current
    val haptics = LocalHapticFeedback.current
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        AnimatedContent(track, Modifier.weight(1f), { fadeIn(tween(220)) togetherWith fadeOut(tween(120)) }, contentKey = Track::id, label = "title") {
            Column {
                Heading(it.title, style = Type.large, lines = 1)
                Label(
                    it.artist.name, Modifier.clip(Shapes.small).tap { ui.open(Route.Artist(it.artist.id)) }.padding(vertical = 4.dp),
                    role = Role.MUTED, lines = 1,
                )
                if (suggested) Label(text(R.string.suggestion), style = Type.small, role = Role.ACCENT, lines = 1)
            }
        }
        if (account.isBorrowed(track)) KeepButton(track, large = true)
        if (suggested) KeepSuggestionButton(track, rememberPlayingList(), large = true)
        val liked = account.isLiked(track)
        val pop = remember { Animatable(1f) }
        LaunchedEffect(liked) {
            if (!liked) return@LaunchedEffect
            pop.snapTo(0.7f)
            pop.animateTo(1f, spring(Spring.DampingRatioMediumBouncy))
        }
        IconButton(
            if (liked) Icons.HeartFilled else Icons.Heart, text(if (liked) R.string.track_unlike else R.string.track_like),
            {
                haptics.performHapticFeedback(if (liked) HapticFeedbackType.ToggleOff else HapticFeedbackType.ToggleOn)
                account.toggleLike(track)
            },
            Modifier.graphicsLayer {
                scaleX = pop.value
                scaleY = pop.value
            },
            glyph = 26.dp, role = if (liked) Role.ACCENT else Role.TEXT, enabled = account.connectivity.online,
        )
    }
}

@Composable
private fun Scrubber() {
    val account = LocalAccount.current
    val player = account.player
    val colors = LocalColors.current
    val haptics = LocalHapticFeedback.current
    val shown = rememberShare(account)
    var dragged by remember { mutableStateOf<Float?>(null) }
    var width by remember { mutableFloatStateOf(1f) }
    val thick by animateFloatAsState(if (dragged == null) 6f else 14f, spring(Spring.DampingRatioMediumBouncy), label = "thick")
    val total = player.durationMs
    fun seek(share: Float) = account.sync.seek((share * total).toLong())
    val drag = object : AxisDrag {
        override fun start() {
            dragged = shown.value
            haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
        }

        override fun move(delta: Float) {
            dragged = ((dragged ?: 0f) + delta / width).coerceIn(0f, 1f)
        }

        override fun end(velocity: Float) {
            dragged?.let(::seek)
            dragged = null
            haptics.performHapticFeedback(HapticFeedbackType.GestureEnd)
        }
    }
    val label = text(R.string.position)
    Column(Modifier.fillMaxWidth().padding(top = 14.dp)) {
        Spacer(
            Modifier.fillMaxWidth().height(36.dp).onSizeChanged { width = maxOf(1f, it.width.toFloat()) }
                .semantics {
                    contentDescription = label
                    progressBarRangeInfo = androidx.compose.ui.semantics.ProgressBarRangeInfo(player.positionMs.toFloat(), 0f..maxOf(1f, total.toFloat()))
                    setProgress { target ->
                        account.sync.seek(target.toLong())
                        true
                    }
                }
                .pointerInput(total) { detectTapGestures { if (total > 0) seek(it.x / size.width) } }
                .axisDrag(Orientation.Horizontal, total > 0, drag)
                .drawBehind {
                    val high = thick.dp.toPx()
                    val top = (size.height - high) / 2
                    val filled = maxOf(high, size.width * (dragged ?: shown.value))
                    drawRoundRect(colors[Role.TEXT], Offset(0f, top), Size(size.width, high), CornerRadius(high / 2), alpha = 0.2f)
                    drawRoundRect(colors[Role.ACCENT], Offset(0f, top), Size(filled, high), CornerRadius(high / 2))
                },
        )
        Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) {
            val position = dragged?.let { (it * total).toLong() } ?: player.positionMs
            Label(duration(position), style = Type.small.tabular, role = Role.MUTED)
            Label(duration(total), style = Type.small.tabular, role = Role.MUTED)
        }
    }
}

@Composable
private fun Controls() {
    val account = LocalAccount.current
    val player = account.player
    val sync = account.sync
    Row(Modifier.fillMaxWidth().padding(vertical = 10.dp), Arrangement.SpaceBetween, Alignment.CenterVertically) {
        ShuffleButton(player.context)
        IconButton(Icons.SkipBackFilled, text(R.string.previous), sync::previous, size = 60.dp, glyph = 30.dp)
        PlayPause(Modifier.size(76.dp).ground(Role.ACCENT, Shapes.round), 32.dp, Role.ON_ACCENT)
        IconButton(Icons.SkipForwardFilled, text(R.string.next), sync::next, size = 60.dp, glyph = 30.dp)
        val next = Repeat.entries[(player.repeat.ordinal + 1) % Repeat.entries.size]
        val label = when (player.repeat) {
            Repeat.OFF -> R.string.repeat_off
            Repeat.ALL -> R.string.repeat_all
            Repeat.ONE -> R.string.repeat_one
        }
        IconButton(
            if (player.repeat == Repeat.ONE) Icons.Repeat1 else Icons.Repeat, text(label), { sync.setRepeat(next) },
            active = player.repeat != Repeat.OFF,
        )
    }
}

@Composable
private fun Foot() {
    val account = LocalAccount.current
    val player = account.player
    val ui = LocalUi.current
    Row(Modifier.fillMaxWidth().padding(bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        val target = player.target
        val (icon, name) = when {
            player.role == PlayerRole.PARTY -> Icons.PartyPopper to text(R.string.party)
            player.role == PlayerRole.REMOTE && target != null -> deviceIcon(target.type) to target.name
            else -> Icons.Smartphone to text(R.string.this_device)
        }
        val role = if (player.role == PlayerRole.LOCAL) Role.TEXT else Role.ACCENT
        Box(Modifier.weight(1f)) {
            Row(
                Modifier.clip(Shapes.round).tap { ui.panel = Panel.DEVICES }.heightIn(min = 46.dp).padding(horizontal = 10.dp),
                Arrangement.spacedBy(8.dp),
                Alignment.CenterVertically,
            ) {
                Glyph(icon, role, size = 20.dp)
                Label(name, style = Type.second, role = role, lines = 1)
            }
        }
        player.current?.let { track ->
            IconButton(Icons.Radio, text(R.string.go_to_radio), {
                account.startRadio(track)
                ui.open(Route.Radio(track.id))
            }, enabled = account.canStartRadio(track))
        }
        IconButton(Icons.ListMusic, text(R.string.queue), { ui.panel = Panel.QUEUE })
    }
}
