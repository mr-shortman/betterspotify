package app.betterspotify.ui

import android.provider.Settings
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.text.selection.LocalTextSelectionColors
import androidx.compose.foundation.text.selection.TextSelectionColors
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import app.betterspotify.R
import app.betterspotify.net.CoverColor
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin
import kotlinx.coroutines.launch

/** The colors of `docs/design.md` §2: lightness and chroma, dark and light. */
enum class Role(internal val dark: Pair<Double, Double>, internal val light: Pair<Double, Double>) {
    CANVAS(0.17 to 0.028, 0.945 to 0.022),
    SURFACE(0.215 to 0.036, 0.985 to 0.008),
    RAISED(0.275 to 0.046, 0.915 to 0.035),
    HOVER(0.33 to 0.055, 0.87 to 0.045),
    TEXT(0.97 to 0.008, 0.22 to 0.03),
    MUTED(0.76 to 0.03, 0.45 to 0.035),
    ACCENT(0.82 to 0.13, 0.48 to 0.13),
    ON_ACCENT(0.2 to 0.05, 1.0 to 0.0),
    HERO(0.42 to 0.115, 0.85 to 0.085),
    HERO_END(0.29 to 0.07, 0.92 to 0.045),
    DANGER(0.78 to 0.13, 0.48 to 0.17),
}

/** `oklch(lightness chroma hue)`; what the screen cannot show is cut off per channel. */
fun oklch(lightness: Double, chroma: Double, hue: Double): Color {
    val a = chroma * cos(hue * PI / 180)
    val b = chroma * sin(hue * PI / 180)
    val long = (lightness + 0.3963377774 * a + 0.2158037573 * b).pow(3)
    val medium = (lightness - 0.1055613458 * a - 0.0638541728 * b).pow(3)
    val short = (lightness - 0.0894841775 * a - 1.2914855480 * b).pow(3)
    fun channel(linear: Double): Float {
        val value = linear.coerceIn(0.0, 1.0)
        return (if (value <= 0.0031308) 12.92 * value else 1.055 * value.pow(1 / 2.4) - 0.055).toFloat()
    }
    return Color(
        channel(4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short),
        channel(-1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short),
        channel(-0.0041960863 * long - 0.7034186147 * medium + 1.7076147010 * short),
    )
}

/** A hue and how much color; everything else is fixed. */
data class Palette(val hue: Double, val tint: Double, val dark: Boolean) {
    operator fun get(role: Role): Color {
        val (lightness, chroma) = if (dark) role.dark else role.light
        // Errors look the same with every cover.
        return if (role == Role.DANGER) oklch(lightness, chroma, 25.0) else oklch(lightness, chroma * tint, hue)
    }

    companion object {
        private val FIXED = mapOf(
            "ocean" to (232.0 to 1.0), "honey" to (85.0 to 1.0), "coral" to (28.0 to 1.0), "fir" to (160.0 to 1.0),
            "lilac" to (310.0 to 1.0), "graphite" to (250.0 to 0.12),
        )
        val SETTINGS = listOf("cover") + FIXED.keys

        /** [setting] is `me.color`, [cover] the color of the current track. */
        fun of(setting: String, cover: CoverColor?, dark: Boolean): Palette {
            val (hue, tint) = FIXED[setting] ?: cover?.let { it.hue to it.saturation } ?: FIXED.getValue("ocean")
            return Palette(hue, tint, dark)
        }
    }
}

/**
 * The colors on the screen. They change with every cover for 700 ms, so nobody reads them while composing: [Label], [Glyph] and
 * [ground] do it when they draw, and a new cover costs no layout.
 */
class Colors(start: Palette) {
    private val hue = Animatable(start.hue.toFloat())
    private val tint = Animatable(start.tint.toFloat())
    private var dark = start.dark
    private var shown = Palette(0.0, 0.0, start.dark)
    private val values = arrayOfNulls<Color>(Role.entries.size)

    operator fun get(role: Role): Color {
        val now = Palette(hue.value.toDouble(), tint.value.toDouble(), dark)
        if (now != shown) {
            shown = now
            values.fill(null)
        }
        return values[role.ordinal] ?: now[role].also { values[role.ordinal] = it }
    }

    suspend fun show(palette: Palette, animated: Boolean) {
        if (!animated) {
            hue.snapTo(palette.hue.toFloat())
            tint.snapTo(palette.tint.toFloat())
            return
        }
        // The short way around the color wheel.
        val way = ((palette.hue - hue.value) % 360 + 540) % 360 - 180
        kotlinx.coroutines.coroutineScope {
            launch { hue.animateTo((hue.value + way).toFloat(), tween(FADE_MS)) }
            launch { tint.animateTo(palette.tint.toFloat(), tween(FADE_MS)) }
        }
    }

    private companion object {
        const val FADE_MS = 700
    }
}

val LocalColors = staticCompositionLocalOf { Colors(Palette(232.0, 1.0, true)) }

/** "Reduce motion": the user switched the animations of the system off. */
val LocalCalm = staticCompositionLocalOf { false }

@OptIn(ExperimentalTextApi::class)
private fun font(weight: Int) = Font(
    R.font.instrument_sans, FontWeight(weight), variationSettings = FontVariation.Settings(FontVariation.weight(weight)),
)

private val Sans = FontFamily(font(400), font(500), font(600), font(700))

/** Sizes of `docs/design.md` §3. */
object Type {
    val page = style(30, FontWeight.SemiBold, 34, -0.025)
    val large = style(24, FontWeight.SemiBold, 29, -0.02)
    val section = style(20, FontWeight.SemiBold, 25, -0.012)
    val title = style(16, FontWeight.SemiBold, 21)
    val body = style(16, FontWeight.Normal, 22)
    val second = style(14, FontWeight.Normal, 19)
    val small = style(12, FontWeight.Medium, 16)

    private fun style(size: Int, weight: FontWeight, line: Int, spacing: Double = 0.0) =
        TextStyle(fontFamily = Sans, fontSize = size.sp, fontWeight = weight, lineHeight = line.sp, letterSpacing = spacing.em)
}

/** Times and counts do not jump while they change. */
val TextStyle.tabular: TextStyle get() = copy(fontFeatureSettings = "tnum")

@Composable
fun AppTheme(setting: String, theme: String, cover: CoverColor?, content: @Composable () -> Unit) {
    val dark = when (theme) {
        "dark" -> true
        "light" -> false
        else -> isSystemInDarkTheme()
    }
    val context = LocalContext.current
    val calm = remember {
        Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
    }
    val palette = Palette.of(setting, cover, dark)
    val colors = remember(dark) { Colors(palette) }
    LaunchedEffect(colors, palette) { colors.show(palette, !calm) }
    CompositionLocalProvider(
        LocalColors provides colors,
        LocalCalm provides calm,
        LocalTextSelectionColors provides TextSelectionColors(palette[Role.ACCENT], palette[Role.ACCENT].copy(alpha = 0.35f)),
    ) {
        // For the few parts of Material: they take the new color at once.
        MaterialTheme(colorScheme = remember(palette) { palette.scheme() }, content = content)
    }
}

private fun Palette.scheme(): ColorScheme {
    val base = if (dark) darkColorScheme() else lightColorScheme()
    return base.copy(
        primary = this[Role.ACCENT],
        onPrimary = this[Role.ON_ACCENT],
        primaryContainer = this[Role.HERO],
        onPrimaryContainer = this[Role.TEXT],
        secondaryContainer = this[Role.HOVER],
        onSecondaryContainer = this[Role.TEXT],
        background = this[Role.CANVAS],
        onBackground = this[Role.TEXT],
        surface = this[Role.SURFACE],
        onSurface = this[Role.TEXT],
        surfaceVariant = this[Role.RAISED],
        onSurfaceVariant = this[Role.MUTED],
        surfaceContainerLowest = this[Role.CANVAS],
        surfaceContainerLow = this[Role.SURFACE],
        surfaceContainer = this[Role.SURFACE],
        surfaceContainerHigh = this[Role.RAISED],
        surfaceContainerHighest = this[Role.RAISED],
        outline = this[Role.MUTED],
        outlineVariant = this[Role.HOVER],
        error = this[Role.DANGER],
    )
}
