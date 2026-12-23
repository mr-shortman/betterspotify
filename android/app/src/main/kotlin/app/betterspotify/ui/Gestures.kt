package app.betterspotify.ui

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.drag
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.lazy.LazyListItemInfo
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.changedToUpIgnoreConsumed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.input.pointer.util.addPointerInputChange
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import kotlin.math.abs
import kotlin.math.sign
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What a finger does along one axis, in px and px/s. */
interface AxisDrag {
    /** Whether a movement in this direction is for this one; otherwise something else may take it. */
    fun wants(direction: Float): Boolean = true
    fun start() = Unit
    fun move(delta: Float)
    fun end(velocity: Float)
}

/**
 * A drag along one axis. It begins only when the finger clearly moves that way, so that scrolling a list never swipes a row and
 * swiping a row never scrolls the list.
 */
@Composable
fun Modifier.axisDrag(axis: Orientation, enabled: Boolean, drag: AxisDrag): Modifier {
    val current by rememberUpdatedState(drag)
    // Without this node a touch inside, for example of a handle, would end when it is switched off.
    val active by rememberUpdatedState(enabled)
    fun along(offset: Offset) = if (axis == Orientation.Horizontal) offset.x else offset.y
    fun across(offset: Offset) = if (axis == Orientation.Horizontal) offset.y else offset.x
    return pointerInput(axis) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            if (!active) return@awaitEachGesture
            val tracker = VelocityTracker()
            tracker.addPointerInputChange(down)
            var total = Offset.Zero
            while (true) {
                val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id } ?: return@awaitEachGesture
                if (change.isConsumed || change.changedToUpIgnoreConsumed()) return@awaitEachGesture
                total += change.positionChange()
                tracker.addPointerInputChange(change)
                val way = along(total)
                if (abs(way) <= viewConfiguration.touchSlop) continue
                if (!current.wants(sign(way))) return@awaitEachGesture
                if (abs(way) < CLEARLY * abs(across(total))) continue
                change.consume()
                break
            }
            current.start()
            val finished = drag(down.id) { change ->
                tracker.addPointerInputChange(change)
                current.move(along(change.positionChange()))
                change.consume()
            }
            val velocity = tracker.calculateVelocity()
            current.end(if (finished) along(Offset(velocity.x, velocity.y)) else 0f)
        }
    }
}

private const val CLEARLY = 1.2f

/** A distance that follows the finger and swings to its place afterwards. */
@Stable
class Swing(private val scope: CoroutineScope, start: Float = 0f) {
    var value by mutableFloatStateOf(start)
        private set
    private var job: Job? = null
    val moving: Boolean get() = job?.isActive == true

    fun hold() {
        job?.cancel()
    }

    fun set(to: Float) {
        job?.cancel()
        value = to
    }

    fun go(to: Float, velocity: Float = 0f, calm: Boolean = false, stiffness: Float = Spring.StiffnessMediumLow, done: () -> Unit = {}) {
        job?.cancel()
        job = scope.launch {
            if (calm) value = to else {
                animate(value, to, velocity, spring(Spring.DampingRatioNoBouncy, stiffness)) { now, _ -> value = now }
            }
            done()
        }
    }
}

@Composable
fun rememberSwing(): Swing {
    val scope = rememberCoroutineScope()
    return remember { Swing(scope) }
}

/** What swiping a row to one side does. */
class SwipeAction(
    val icon: ImageVector,
    val label: String,
    val danger: Boolean = false,
    /** The row goes away; otherwise it comes back. */
    val dismisses: Boolean = false,
    val run: () -> Unit,
)

/** The finger on a row. It changes only what is drawn: a list with many rows is not composed again while one is swiped. */
@Stable
private class RowSwipe(private val swing: Swing, private val haptics: HapticFeedback) : AxisDrag {
    var right: SwipeAction? = null
    var left: SwipeAction? = null
    var calm = false
    var distance = 1f
    var quick = 1f
    var width = 0f

    /** Letting go now is enough. */
    var ready by mutableStateOf(false)
        private set

    /** Where the finger is; the row stays a little behind it when it is far. */
    private var finger = 0f

    fun action(way: Float) = if (way > 0) right else left

    override fun wants(direction: Float) = action(direction) != null

    override fun start() {
        swing.hold()
        finger = swing.value
        ready = false
    }

    override fun move(delta: Float) {
        finger += delta
        val action = action(finger)
        if (action == null) finger = 0f
        val far = abs(finger) - distance
        swing.set(if (far <= 0 || action?.dismisses == true) finger else sign(finger) * (distance + far * RESISTANCE))
        val now = abs(finger) >= distance
        if (now == ready) return
        ready = now
        haptics.performHapticFeedback(if (now) HapticFeedbackType.GestureThresholdActivate else HapticFeedbackType.SegmentTick)
    }

    override fun end(velocity: Float) {
        val action = action(finger)
        val along = velocity * sign(finger)
        val flung = along > quick && abs(finger) > distance / 3
        // Thrown back: the user thought better of it.
        if (action == null || along < -quick || !(ready || flung)) return swing.go(0f, velocity, calm)
        if (!ready) haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
        ready = true
        if (!action.dismisses) {
            action.run()
            return swing.go(0f, 0f, calm)
        }
        swing.go(sign(finger) * width, velocity, calm) {
            action.run()
            // Taken back, or refused by the server: the row is there again.
            swing.set(0f)
        }
    }
}

/**
 * A row that can be swiped. The mark of the action comes out behind it and takes color, with a tick for the finger, once letting
 * go is enough. A short, quick swipe is enough as well.
 */
@Composable
fun SwipeRow(
    right: SwipeAction?,
    left: SwipeAction?,
    modifier: Modifier = Modifier,
    content: @Composable BoxScope.() -> Unit,
) {
    val swing = rememberSwing()
    val haptics = LocalHapticFeedback.current
    val swipe = remember { RowSwipe(swing, haptics) }
    val density = LocalDensity.current
    val calm = LocalCalm.current
    SideEffect {
        swipe.right = right
        swipe.left = left
        swipe.calm = calm
        swipe.distance = with(density) { DISTANCE.toPx() }
        swipe.quick = with(density) { QUICK.toPx() }
    }
    val side by remember { derivedStateOf { sign(swing.value) } }
    val shown = if (side > 0) right else if (side < 0) left else null
    val actions = listOfNotNull(right, left).map { action ->
        CustomAccessibilityAction(action.label) {
            action.run()
            true
        }
    }
    Box(
        modifier.fillMaxWidth().onSizeChanged { swipe.width = it.width.toFloat() }
            .semantics { customActions = actions }
            .axisDrag(Orientation.Horizontal, right != null || left != null, swipe),
    ) {
        if (shown != null) {
            val pop by animateFloatAsState(if (swipe.ready) 1.15f else 0.9f, spring(Spring.DampingRatioMediumBouncy), label = "mark")
            Box(
                Modifier.matchParentSize().padding(vertical = 2.dp).ground(Shapes.card) {
                    if (!swipe.ready) Role.RAISED else if (shown.danger) Role.DANGER else Role.ACCENT
                }.padding(horizontal = 24.dp),
                if (side > 0) Alignment.CenterStart else Alignment.CenterEnd,
            ) { Glyph(shown.icon, Modifier.scale(pop)) { if (swipe.ready) Role.ON_ACCENT else Role.MUTED } }
        }
        Box(
            Modifier.graphicsLayer { translationX = swing.value }
                .then(if (side != 0f) Modifier.ground(Role.CANVAS, Shapes.card) else Modifier),
            content = content,
        )
    }
}

private val DISTANCE = 76.dp
private val QUICK = 700.dp
private const val RESISTANCE = 0.3f

/** Moves rows of a list with the finger. [move] changes the shown list at once, [drop] comes when the row is let go. */
@Stable
class Reorder(
    val list: LazyListState,
    private val scope: CoroutineScope,
    private val haptics: HapticFeedback,
) {
    var canMove: (key: Any) -> Boolean = { true }
    var move: (from: Any, to: Any) -> Unit = { _, _ -> }
    var drop: () -> Unit = {}

    var key by mutableStateOf<Any?>(null)
        private set

    /** Upper edge of the row under the finger, in the window of the list. */
    private var top by mutableFloatStateOf(0f)
    private var scrolling: Job? = null

    private fun item(key: Any?): LazyListItemInfo? = list.layoutInfo.visibleItemsInfo.firstOrNull { it.key == key }

    fun offsetOf(key: Any): Float = if (key == this.key) top - (item(key)?.offset ?: return 0f) else 0f

    internal fun start(key: Any) {
        val item = item(key) ?: return
        this.key = key
        top = item.offset.toFloat()
        haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
        scrolling = scope.launch {
            // Near the edge the list moves along.
            while (true) {
                delay(FRAME_MS)
                val speed = speed()
                if (speed != 0f) {
                    list.scrollBy(speed)
                    settle()
                }
            }
        }
    }

    private fun speed(): Float {
        val height = item(key)?.size ?: return 0f
        val layout = list.layoutInfo
        val above = layout.viewportStartOffset + layout.beforeContentPadding - top
        val below = top + height - (layout.viewportEndOffset - layout.afterContentPadding)
        return when {
            above > 0 -> -minOf(above * PULL, MAX_SPEED)
            below > 0 -> minOf(below * PULL, MAX_SPEED)
            else -> 0f
        }
    }

    internal fun drag(delta: Float) {
        top += delta
        settle()
    }

    private fun settle() {
        val dragged = item(key) ?: return
        val middle = top + dragged.size / 2f
        val target = list.layoutInfo.visibleItemsInfo.firstOrNull {
            it.key != key && middle >= it.offset && middle <= it.offset + it.size && canMove(it.key)
        } ?: return
        // The list would follow its first row out of sight.
        if (dragged.index == list.firstVisibleItemIndex || target.index == list.firstVisibleItemIndex) {
            list.requestScrollToItem(list.firstVisibleItemIndex, list.firstVisibleItemScrollOffset)
        }
        move(dragged.key, target.key)
        haptics.performHapticFeedback(HapticFeedbackType.SegmentFrequentTick)
    }

    internal fun end() {
        scrolling?.cancel()
        if (key == null) return
        key = null
        haptics.performHapticFeedback(HapticFeedbackType.GestureEnd)
        drop()
    }

    private companion object {
        const val FRAME_MS = 8L
        const val PULL = 0.12f
        const val MAX_SPEED = 28f
    }
}

@Composable
fun rememberReorder(list: LazyListState): Reorder {
    val scope = rememberCoroutineScope()
    val haptics = LocalHapticFeedback.current
    return remember(list) { Reorder(list, scope, haptics) }
}

/** The row: under the finger it floats above the others, which make room. */
@Composable
fun Modifier.reorderable(item: LazyItemScope, reorder: Reorder, key: Any): Modifier =
    if (reorder.key == key) {
        zIndex(1f).graphicsLayer {
            translationY = reorder.offsetOf(key)
            scaleX = 1.02f
            scaleY = 1.02f
            shadowElevation = 12.dp.toPx()
            shape = Shapes.card
        }.ground(Role.RAISED, Shapes.card)
    } else {
        with(item) { animateItem() }
    }

/** What the finger takes hold of. */
fun Modifier.grip(reorder: Reorder, key: Any): Modifier = pointerInput(reorder, key) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false)
        down.consume()
        reorder.start(key)
        drag(down.id) {
            reorder.drag(it.positionChange().y)
            it.consume()
        }
        reorder.end()
    }
}
