package app.betterspotify.ui

import androidx.annotation.StringRes
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActionScope
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import app.betterspotify.R

/** The shapes of `docs/design.md` §4. */
object Shapes {
    val large = RoundedCornerShape(24.dp)
    val card = RoundedCornerShape(16.dp)
    val small = RoundedCornerShape(12.dp)
    val round = CircleShape
}

// --- drawing with the colors of the music ---------------------------------------------------------------------

@Composable
fun Label(
    text: String,
    modifier: Modifier = Modifier,
    style: TextStyle = Type.body,
    role: Role = Role.TEXT,
    lines: Int = Int.MAX_VALUE,
    align: TextAlign? = null,
) {
    val colors = LocalColors.current
    BasicText(
        text, modifier, if (align == null) style else style.copy(textAlign = align),
        maxLines = lines, overflow = TextOverflow.Ellipsis, color = { colors[role] },
    )
}

@Composable
fun Heading(text: String, modifier: Modifier = Modifier, style: TextStyle = Type.section, lines: Int = 2) =
    Label(text, modifier.semantics { heading() }, style, lines = lines)

@Composable
fun Glyph(
    icon: ImageVector,
    modifier: Modifier = Modifier,
    size: Dp = 22.dp,
    /** null when something next to it says the same. */
    label: String? = null,
    role: () -> Role,
) {
    val colors = LocalColors.current
    val painter = rememberVectorPainter(icon)
    val described = if (label == null) modifier else modifier.semantics { contentDescription = label }
    Spacer(described.size(size).drawBehind {
        with(painter) { draw(this@drawBehind.size, colorFilter = ColorFilter.tint(colors[role()])) }
    })
}

@Composable
fun Glyph(icon: ImageVector, role: Role, modifier: Modifier = Modifier, size: Dp = 22.dp, label: String? = null) =
    Glyph(icon, modifier, size, label) { role }

@Composable
fun Modifier.ground(role: Role, shape: Shape = RectangleShape, alpha: Float = 1f): Modifier = ground(shape, alpha) { role }

@Composable
fun Modifier.ground(shape: Shape, alpha: Float = 1f, role: () -> Role): Modifier {
    val colors = LocalColors.current
    return drawWithCache {
        val outline = shape.createOutline(size, layoutDirection, this)
        onDrawBehind { drawOutline(outline, colors[role()], alpha = alpha) }
    }
}

/** The gradient of heads and of what is active. */
@Composable
fun Modifier.hero(shape: Shape = Shapes.large): Modifier {
    val colors = LocalColors.current
    return drawWithCache {
        val outline = shape.createOutline(size, layoutDirection, this)
        onDrawBehind {
            val brush = Brush.linearGradient(
                listOf(colors[Role.HERO], colors[Role.HERO_END]), Offset.Zero, Offset(size.width, size.height),
            )
            drawOutline(outline, brush)
        }
    }
}

// --- buttons --------------------------------------------------------------------------------------------------

/** The main button: round, with the accent color. */
@Composable
fun MainButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    enabled: Boolean = true,
    busy: Boolean = false,
) = TextButton(text, onClick, modifier, icon, enabled && !busy, Role.ACCENT, Role.ON_ACCENT, busy)

/** On a raised ground; [active] like a chip that is chosen. */
@Composable
fun QuietButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    enabled: Boolean = true,
    active: Boolean = false,
    danger: Boolean = false,
) = TextButton(
    text, onClick, modifier, icon, enabled, if (active) Role.TEXT else Role.RAISED,
    if (active) Role.CANVAS else if (danger) Role.DANGER else Role.TEXT,
)

@Composable
private fun TextButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier,
    icon: ImageVector?,
    enabled: Boolean,
    ground: Role,
    content: Role,
    busy: Boolean = false,
) = Row(
    modifier.alpha(if (enabled || busy) 1f else 0.4f).clip(Shapes.round).ground(ground, Shapes.round)
        .clickable(enabled, role = androidx.compose.ui.semantics.Role.Button, onClick = onClick)
        .heightIn(min = 46.dp).padding(horizontal = 18.dp),
    Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
    Alignment.CenterVertically,
) {
    if (busy) Spinner(20.dp, content) else if (icon != null) Glyph(icon, content, size = 20.dp)
    Label(text, style = Type.title, role = content, lines = 1)
}

/** A round button without text; [active] fills it with the accent color (rule 9 of the design). */
@Composable
fun IconButton(
    icon: ImageVector,
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    size: Dp = 46.dp,
    glyph: Dp = 22.dp,
    enabled: Boolean = true,
    active: Boolean = false,
    /** Null: no ground until it is active. */
    ground: Role? = null,
    role: Role = Role.TEXT,
) {
    val base = modifier.alpha(if (enabled) 1f else 0.4f).size(size).clip(Shapes.round)
    val back = if (active) Role.ACCENT else ground
    Box(
        (if (back == null) base else base.ground(back, Shapes.round))
            .clickable(enabled, onClickLabel = label, role = androidx.compose.ui.semantics.Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        Alignment.Center,
    ) { Glyph(icon, if (active) Role.ON_ACCENT else role, size = glyph) }
}

/** One of several to choose from. */
@Composable
fun Chip(text: String, chosen: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) = Box(
    modifier.clip(Shapes.round).ground(Shapes.round) { if (chosen) Role.TEXT else Role.RAISED }
        .clickable(role = androidx.compose.ui.semantics.Role.Tab, onClick = onClick)
        .heightIn(min = 40.dp).padding(horizontal = 16.dp).semantics { this[androidx.compose.ui.semantics.SemanticsProperties.Selected] = chosen },
    Alignment.Center,
) { Label(text, style = Type.second.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.Medium), role = if (chosen) Role.CANVAS else Role.TEXT, lines = 1) }

@Composable
fun Modifier.tap(enabled: Boolean = true, onLongClick: (() -> Unit)? = null, onClick: () -> Unit): Modifier {
    val haptics = LocalHapticFeedback.current
    return combinedClickable(
        enabled,
        onLongClick = onLongClick?.let {
            {
                haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                it()
            }
        },
        // The one above, so that both do not come together.
        hapticFeedbackEnabled = false,
        onClick = onClick,
    )
}

// --- input ----------------------------------------------------------------------------------------------------

@Composable
fun Field(
    value: String,
    onChange: (String) -> Unit,
    hint: String,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    lines: Int = 1,
    shape: Shape = Shapes.card,
    keyboard: KeyboardOptions = KeyboardOptions.Default,
    onDone: (KeyboardActionScope.() -> Unit)? = null,
    transformation: VisualTransformation = VisualTransformation.None,
    trailing: @Composable () -> Unit = {},
) {
    val colors = LocalColors.current
    BasicTextField(
        value, onChange, modifier.semantics { contentDescription = hint },
        textStyle = Type.body.copy(color = colors[Role.TEXT]),
        cursorBrush = SolidColor(colors[Role.ACCENT]),
        singleLine = lines == 1,
        maxLines = lines,
        keyboardOptions = keyboard,
        keyboardActions = KeyboardActions(onDone, onDone, onDone, null, onDone, onDone),
        visualTransformation = transformation,
        decorationBox = { input ->
            Row(
                Modifier.fillMaxWidth().ground(Role.RAISED, shape).heightIn(min = 50.dp).padding(start = 16.dp, end = 4.dp),
                Arrangement.spacedBy(12.dp),
                Alignment.CenterVertically,
            ) {
                if (icon != null) Glyph(icon, Role.MUTED, size = 20.dp)
                Box(Modifier.weight(1f).padding(vertical = 12.dp)) {
                    if (value.isEmpty()) Label(hint, role = Role.MUTED, lines = 1)
                    input()
                }
                trailing()
            }
        },
    )
}

/** A row that switches something. */
@Composable
fun SwitchRow(
    title: String,
    on: Boolean,
    onChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    note: String? = null,
    enabled: Boolean = true,
) = Row(
    modifier.fillMaxWidth().alpha(if (enabled) 1f else 0.5f)
        .clickable(enabled, role = androidx.compose.ui.semantics.Role.Switch) { onChange(!on) }.padding(vertical = 8.dp),
    Arrangement.spacedBy(16.dp),
    Alignment.CenterVertically,
) {
    Column(Modifier.weight(1f)) {
        Label(title, style = Type.title)
        if (note != null) Label(note, style = Type.second, role = Role.MUTED)
    }
    Switch(on, null, enabled = enabled)
}

/** [onDone] comes when the finger leaves it. */
@Composable
fun LevelSlider(
    value: Float,
    onChange: (Float) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    range: ClosedFloatingPointRange<Float> = 0f..1f,
    steps: Int = 0,
    enabled: Boolean = true,
    onDone: () -> Unit = {},
) = Slider(
    value, onChange, modifier.semantics { contentDescription = label }, enabled, range, steps, onDone,
    colors = SliderDefaults.colors(activeTickColor = androidx.compose.ui.graphics.Color.Transparent, inactiveTickColor = androidx.compose.ui.graphics.Color.Transparent),
)

/** A slider that shows where the finger is, and tells [onSet] only where it rests. */
@Composable
fun SettledSlider(
    value: Float,
    label: String,
    range: ClosedFloatingPointRange<Float>,
    modifier: Modifier = Modifier,
    steps: Int = 0,
    text: @Composable (Float) -> Unit,
    onSet: (Float) -> Unit,
) {
    var dragged by remember { mutableStateOf<Float?>(null) }
    Row(modifier.fillMaxWidth(), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
        LevelSlider(dragged ?: value, { dragged = it }, label, Modifier.weight(1f), range, steps) {
            dragged?.let(onSet)
            dragged = null
        }
        text(dragged ?: value)
    }
}

// --- states ---------------------------------------------------------------------------------------------------

@Composable
fun Spinner(size: Dp = 28.dp, role: Role = Role.ACCENT) {
    val colors = LocalColors.current
    CircularProgressIndicator(Modifier.size(size), colors[role], strokeWidth = size / 9)
}

/** How much is done, from 0 to 1. */
@Composable
fun Ring(share: Float, size: Dp = 20.dp) {
    val colors = LocalColors.current
    CircularProgressIndicator({ share }, Modifier.size(size), colors[Role.ACCENT], size / 7, colors[Role.HOVER])
}

/** Nothing to show, or trouble. */
@Composable
fun Notice(icon: ImageVector, title: String, text: String? = null, action: @Composable () -> Unit = {}) =
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 48.dp),
        Arrangement.spacedBy(10.dp),
        Alignment.CenterHorizontally,
    ) {
        Glyph(icon, Role.MUTED, size = 40.dp)
        Label(title, style = Type.section, align = TextAlign.Center)
        if (text != null) Label(text, style = Type.second, role = Role.MUTED, align = TextAlign.Center)
        action()
    }

// --- dialogs and sheets ---------------------------------------------------------------------------------------

@Composable
fun Confirm(
    title: String,
    text: String,
    confirm: String,
    onClose: () -> Unit,
    danger: Boolean = false,
    onConfirm: () -> Unit,
) = Dialog(onClose) {
    Column(
        Modifier.widthIn(max = 420.dp).ground(Role.SURFACE, Shapes.large).padding(24.dp),
        Arrangement.spacedBy(12.dp),
    ) {
        Heading(title, lines = 3)
        Label(text, role = Role.MUTED)
        Row(Modifier.fillMaxWidth().padding(top = 8.dp), Arrangement.spacedBy(10.dp, Alignment.End)) {
            QuietButton(stringResource(R.string.cancel), onClose)
            val run = {
                onClose()
                onConfirm()
            }
            if (danger) QuietButton(confirm, run, danger = true) else MainButton(confirm, run)
        }
    }
}

/** Comes from the bottom edge and goes away with a swipe. */
@Composable
fun Sheet(onClose: () -> Unit, whole: Boolean = false, content: @Composable ColumnScope.() -> Unit) {
    ModalBottomSheet(
        onClose,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = !whole),
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
        containerColor = MaterialTheme.colorScheme.surface,
        contentColor = MaterialTheme.colorScheme.onSurface,
        dragHandle = {
            Spacer(Modifier.padding(top = 12.dp, bottom = 8.dp).size(36.dp, 4.dp).ground(Role.HOVER, Shapes.round))
        },
        content = content,
    )
}

/** One line of a menu. */
@Composable
fun MenuItem(
    icon: ImageVector,
    text: String,
    onClick: () -> Unit,
    enabled: Boolean = true,
    danger: Boolean = false,
    trailing: @Composable () -> Unit = {},
) = Row(
    Modifier.fillMaxWidth().alpha(if (enabled) 1f else 0.4f).clickable(enabled, onClick = onClick)
        .heightIn(min = 52.dp).padding(horizontal = 24.dp),
    Arrangement.spacedBy(18.dp),
    Alignment.CenterVertically,
) {
    val role = if (danger) Role.DANGER else Role.TEXT
    Glyph(icon, role)
    Label(text, Modifier.weight(1f), role = role, lines = 1)
    trailing()
}

@Composable
fun MenuLine() = Spacer(
    Modifier.padding(horizontal = 24.dp, vertical = 6.dp).fillMaxWidth().height(1.dp).ground(Role.RAISED),
)

@Composable
fun text(@StringRes id: Int, vararg values: Any): String = stringResource(id, *values)
