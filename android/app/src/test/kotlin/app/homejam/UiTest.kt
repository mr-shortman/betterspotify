package app.homejam

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import app.homejam.net.CoverColor
import app.homejam.party.QrCode
import app.homejam.ui.Palette
import app.homejam.ui.Role
import app.homejam.ui.duration
import app.homejam.ui.extractLink
import java.security.MessageDigest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UiTest {
    private fun contrast(a: Color, b: Color): Double {
        val light = maxOf(a.luminance(), b.luminance())
        val dark = minOf(a.luminance(), b.luminance())
        return (light + 0.05) / (dark + 0.05)
    }

    /** The pairs of `frontend/src/theme/oklch.test.ts`. */
    @Test
    fun `text can be read with every cover`() {
        val grounds = listOf(Role.CANVAS, Role.SURFACE, Role.RAISED)
        val pairs = grounds.flatMap { ground -> listOf(Role.TEXT, Role.MUTED, Role.ACCENT, Role.DANGER).map { it to ground } } +
            listOf(Role.ON_ACCENT to Role.ACCENT, Role.TEXT to Role.HERO, Role.TEXT to Role.HERO_END, Role.CANVAS to Role.TEXT)
        for (dark in listOf(true, false)) for (tint in listOf(0.0, 0.5, 1.0)) for (hue in 0 until 360 step 5) {
            val palette = Palette(hue.toDouble(), tint, dark)
            for ((text, ground) in pairs) {
                val contrast = contrast(palette[text], palette[ground])
                assertTrue("$text on $ground, hue $hue, tint $tint, dark $dark: $contrast", contrast >= 4.5)
            }
        }
    }

    @Test
    fun `the color comes from the cover or the setting`() {
        val cover = CoverColor(30.0, 0.5)
        assertEquals(Palette(30.0, 0.5, true), Palette.of("cover", cover, true))
        assertEquals(Palette(232.0, 1.0, false), Palette.of("cover", null, false))
        assertEquals(Palette(85.0, 1.0, true), Palette.of("honey", cover, true))
    }

    /** Compared with `qrcode-generator` of the web app. Each of them chooses one of eight masks, and all of those are right. */
    @Test
    fun `draws the same QR code as the web app`() {
        fun check(text: String, size: Int, expected: String) {
            val hashes = (0..7).map { mask ->
                val code = QrCode.of(text, mask)
                assertEquals(size, code.size)
                val modules = buildString { for (y in 0 until size) for (x in 0 until size) append(if (code[x, y]) '1' else '0') }
                MessageDigest.getInstance("SHA-256").digest(modules.toByteArray()).joinToString("") { "%02x".format(it) }.take(16)
            }
            assertTrue("$text: $hashes", expected in hashes)
        }
        check("https://music.example.net/party/abc123", 29, "51c7e2f8d139ea38")
        check("https://pi-backup.example-tailnet.ts.net/party/0123456789abcdefghijklmnopqrstuvwxyz", 37, "61aca80e394e00ca")
        check("x".repeat(130), 49, "5890cb04d7c948fc")
        check("y".repeat(200), 57, "e899ce6f02508051")
    }

    @Test
    fun `finds the link in a shared text`() {
        assertEquals("https://youtu.be/abc?t=1", extractLink("Listen to this: https://youtu.be/abc?t=1."))
        assertEquals("https://open.spotify.com/playlist/1", extractLink("(https://open.spotify.com/playlist/1)"))
        assertEquals("https://on.soundcloud.com/1tHgY", extractLink("Listen to Song on #SoundCloud https://on.soundcloud.com/1tHgY"))
        assertNull(extractLink("https://example.com/youtube.com"))
        assertNull(extractLink("no link"))
    }

    @Test
    fun `writes times`() {
        assertEquals("0:05", duration(5400))
        assertEquals("1:02:03", duration(3_723_000))
    }
}
