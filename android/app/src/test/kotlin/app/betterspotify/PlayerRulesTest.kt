package app.betterspotify

import app.betterspotify.net.AppJson
import app.betterspotify.player.Crossfade
import app.betterspotify.player.Play
import app.betterspotify.player.PlayCounter
import app.betterspotify.player.QueueRules
import app.betterspotify.player.Repeat
import java.io.File
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

fun shared(name: String): String = File("../../shared/$name").readText()

/** The cases of `shared/queue-cases.json` that the app decides by itself; the others change the queue. */
class QueueRulesTest {
    @Serializable
    data class State(
        val queue: List<Long>? = null,
        val index: Int? = null,
        val repeat: Repeat? = null,
        @SerialName("is_playing") val isPlaying: Boolean? = null,
        @SerialName("position_ms") val positionMs: Long? = null,
    )

    @Serializable
    data class Command(val type: String)

    @Serializable
    data class Case(
        val name: String,
        val state: State,
        val command: Command,
        val unready: List<Long> = emptyList(),
        val expected: State,
    )

    @Test
    fun `follows the shared cases`() {
        val cases = AppJson.decodeFromString<List<Case>>(shared("queue-cases.json"))
            .filter { it.command.type in setOf("next", "previous", "ended") }
        assertTrue(cases.size >= 10)
        for (case in cases) {
            val (queue, index, repeat, playing, position) = case.state
            val step = when (case.command.type) {
                "next" -> QueueRules.next(queue!!.size, index!!, playing!!, repeat!!) { queue[it] !in case.unready }
                "previous" -> QueueRules.previous(index!!, position!!, playing!!)
                else -> QueueRules.ended(queue!!.size, index!!, repeat!!)
            }
            val expected = case.expected
            assertEquals(case.name, expected.index ?: index, step?.index ?: index)
            expected.isPlaying?.let { assertEquals(case.name, it, step?.playing ?: playing) }
            expected.positionMs?.let { assertEquals(case.name, it, step?.positionMs ?: position) }
        }
    }

    @Test
    fun `skips what is not on the device`() {
        val stored = setOf(0, 3)
        assertEquals(3, QueueRules.nextAvailable(5, 1, Repeat.OFF, stored::contains))
        assertEquals(0, QueueRules.nextAvailable(5, 3, Repeat.ALL, stored::contains))
        assertEquals("the neighbour when there is none", 2, QueueRules.nextAvailable(5, 1, Repeat.OFF) { false })
        assertNull(QueueRules.nextAvailable(5, 4, Repeat.OFF, stored::contains))
    }
}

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
