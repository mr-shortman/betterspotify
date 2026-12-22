package app.betterspotify.player

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin

/** The numbers of the crossfade (SPEC §5), the same as in `player/crossfade.ts` of the web app. */
object Crossfade {
    data class Gains(val outgoing: Double, val incoming: Double)

    /** How long two tracks overlap: at most a third of the shorter one, so that short tracks are still heard. */
    fun length(settingMs: Long, durationMs: Long, nextDurationMs: Long): Long {
        if (settingMs <= 0 || durationMs <= 0) return 0
        val shorter = if (nextDurationMs > 0) min(durationMs, nextDurationMs) else durationMs
        return min(settingMs, shorter / 3)
    }

    /** Volume factors at [progress] (0 to 1). Equal power: the sum sounds equally loud all the time. */
    fun gains(progress: Double): Gains {
        val angle = progress.coerceIn(0.0, 1.0) * PI / 2
        return Gains(cos(angle), sin(angle))
    }
}
