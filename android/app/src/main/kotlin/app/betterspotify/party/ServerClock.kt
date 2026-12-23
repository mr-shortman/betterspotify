package app.betterspotify.party

import app.betterspotify.net.ServerTime
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** The clock of the server, estimated like NTP: of several requests the fastest one is the most exact. */
class ServerClock(
    private val scope: CoroutineScope,
    /** In ms; goes on while the device sleeps. */
    private val local: () -> Double,
    private val fetch: suspend () -> ServerTime,
) {
    private class Sample(val at: Double, val roundTrip: Double, val offset: Double)

    private var samples: List<Sample> = emptyList()
    private var epoch: String? = null
    private var offset: Double? = null
    private var job: Job? = null

    fun start() {
        if (job != null) return
        job = scope.launch {
            var count = 0
            while (true) {
                sample()
                count += 1
                delay(if (count < BURST) BURST_PAUSE_MS else PAUSE_MS)
            }
        }
    }

    fun stop() {
        job?.cancel()
        job = null
    }

    /** After a restart of the server its clock counts from another beginning. */
    fun expect(epoch: String) {
        if (this.epoch == null || this.epoch == epoch) return
        forget()
        if (job == null) return
        stop()
        start()
    }

    /** Null while it is not known. */
    fun now(): Double? = offset?.let { local() + it }

    private fun forget() {
        samples = emptyList()
        offset = null
        epoch = null
    }

    private suspend fun sample() {
        val sent = local()
        val answer = try {
            fetch()
        } catch (_: IOException) {
            return
        }
        val received = local()
        if (epoch != null && epoch != answer.epoch) forget()
        epoch = answer.epoch
        // The clocks of two devices drift apart, so old samples expire.
        samples = samples.filter { received - it.at <= MAX_AGE_MS } +
            Sample(received, received - sent, answer.nowMs - (sent + received) / 2)
        offset = samples.sortedBy(Sample::roundTrip).take(BEST).map(Sample::offset).average()
    }

    private companion object {
        const val BURST = 7
        const val BURST_PAUSE_MS = 40L
        const val PAUSE_MS = 10_000L
        const val MAX_AGE_MS = 90_000.0
        const val BEST = 3
    }
}
