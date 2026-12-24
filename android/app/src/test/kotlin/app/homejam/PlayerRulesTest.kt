package app.homejam

import androidx.media3.common.PlaybackException
import app.homejam.player.Crossfade
import app.homejam.player.Play
import app.homejam.player.PlayCounter
import app.homejam.player.isFlacToBlame
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

fun shared(name: String): String = File("../../shared/$name").readText()

/** The same numbers as in `player/crossfade.test.ts`. */
class CrossfadeTest {
    @Test
    fun `is the setting but at most a third of the shorter track`() {
        assertEquals(12_000, Crossfade.length(12_000, 180_000, 200_000))
        assertEquals(10_000, Crossfade.length(12_000, 180_000, 30_000))
        assertEquals(5000, Crossfade.length(12_000, 15_000, 200_000))
        assertEquals(5000, Crossfade.length(5000, 180_000, 0))
        assertEquals("off", 0, Crossfade.length(0, 180_000, 180_000))
    }

    @Test
    fun `goes from one track to the other with the same power`() {
        assertEquals(Crossfade.Gains(1.0, 0.0), Crossfade.gains(0.0))
        assertEquals(1.0, Crossfade.gains(2.0).incoming, 1e-9)
        for (progress in listOf(0.2, 0.5, 0.9)) {
            val (outgoing, incoming) = Crossfade.gains(progress)
            assertEquals(1.0, outgoing * outgoing + incoming * incoming, 1e-9)
        }
    }
}

class FlacTest {
    @Test
    fun `a lost connection says nothing against the FLAC stream`() = runBlocking {
        val lost = listOf(
            PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
            PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT,
        )
        for (code in lost) {
            assertFalse(isFlacToBlame(code) { false })
            assertTrue(isFlacToBlame(code) { true })
        }
    }

    @Test
    fun `a song that cannot be decoded is played in AAC without asking for the server`() = runBlocking {
        assertTrue(isFlacToBlame(PlaybackException.ERROR_CODE_DECODING_FAILED) { error("not needed") })
        assertTrue(isFlacToBlame(PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS) { error("not needed") })
    }
}

class PlayCounterTest {
    private var now = 0L
    private val counter = PlayCounter { now }

    private fun listen(ms: Long): Play? {
        counter.sound(true)
        now += ms
        val play = counter.check()
        counter.sound(false)
        return play
    }

    @Test
    fun `counts once after 30 seconds`() {
        counter.start(1, 180_000)
        assertNull(listen(29_999))
        now += 100_000
        assertEquals(Play(1, 30_000), listen(1))
        assertNull(listen(100_000))
    }

    @Test
    fun `counts half of a short track`() {
        counter.start(1, 40_000)
        assertNull(listen(19_999))
        assertEquals(Play(1, 20_000), listen(1))
    }

    @Test
    fun `counts a track again when it starts over`() {
        counter.start(1, 180_000)
        listen(30_000)
        counter.start(1, 180_000)
        assertNull(listen(29_000))
        assertEquals(Play(1, 30_000), listen(1000))
    }

    @Test
    fun `counts on where another device stopped`() {
        counter.takeOver(1, 180_000, 20_000)
        assertEquals(Play(1, 30_000), listen(10_000))
        counter.takeOver(1, 180_000, 30_000)
        assertNull("counted there", listen(60_000))
    }

    @Test
    fun `begins to measure anew when the track changes while there is sound`() {
        counter.start(1, 180_000)
        counter.sound(true)
        now += 29_000
        counter.start(2, 180_000)
        now += 29_000
        assertNull(counter.check())
        now += 1000
        assertEquals(Play(2, 30_000), counter.check())
    }
}
