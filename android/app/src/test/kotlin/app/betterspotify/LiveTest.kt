package app.betterspotify

import app.betterspotify.net.AliveAnswer
import app.betterspotify.net.Connectivity
import app.betterspotify.net.KnownVersions
import app.betterspotify.net.ServerTime
import app.betterspotify.party.Correction
import app.betterspotify.party.ServerClock
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class LiveTest {
    @Test
    fun `knows what changed while there was no stream`() {
        val versions = KnownVersions()
        assertEquals("everything is loaded at the start", emptySet<String>(), versions.sync("a", mapOf("likes" to 1)))
        versions.see("likes:2")
        assertTrue(versions.isCurrent(AliveAnswer("a", 0, mapOf("likes" to 2))))
        assertFalse(versions.isCurrent(AliveAnswer("a", 0, mapOf("likes" to 3))))
        assertEquals(setOf("jobs"), versions.sync("a", mapOf("likes" to 2, "jobs" to 1)))
        assertNull("the server restarted", versions.sync("b", mapOf("likes" to 1)))
    }

    @Test
    fun `the offline mode asks nobody`() = runTest {
        var probes = 0
        val changes = mutableListOf<Boolean>()
        val connectivity = Connectivity(backgroundScope) {
            probes += 1
            true
        }
        connectivity.onChange(changes::add)
        connectivity.switchOfflineMode(true)
        assertFalse(connectivity.check())
        advanceTimeBy(60_000)
        assertEquals(0, probes)
        connectivity.switchOfflineMode(false)
        runCurrent()
        assertEquals(listOf(false, true), changes)
    }

    @Test
    fun `asks until the server is back`() = runTest {
        var there = false
        val connectivity = Connectivity(backgroundScope) { there }
        assertFalse(connectivity.check())
        advanceTimeBy(Connectivity.RETRY_MS * 3)
        assertFalse(connectivity.online)
        there = true
        advanceTimeBy(Connectivity.RETRY_MS + 1)
        assertTrue(connectivity.online)
    }

    @Test
    fun `the fastest answers set the clock`() = runTest {
        var slow = false
        val clock = ServerClock(backgroundScope, { currentTime.toDouble() }) {
            // The way there takes longer, so slow answers are wrong.
            delay(if (slow) 300 else 10)
            slow = !slow
            val answer = ServerTime("a", currentTime + 5000.0)
            delay(10)
            answer
        }
        assertNull(clock.now())
        clock.start()
        advanceTimeBy(2000)
        assertEquals(currentTime + 5000.0, clock.now()!!, 1.0)
    }

    @Test
    fun `a speaker comes back slowly when it is near and jumps when it is far`() {
        assertEquals(Correction.None, Correction.of(10))
        assertEquals(Correction.Drift(0.98f, 5000), Correction.of(100))
        assertEquals(Correction.Drift(1.02f, 2500), Correction.of(-50))
        assertEquals(Correction.Jump, Correction.of(-900))
    }
}
