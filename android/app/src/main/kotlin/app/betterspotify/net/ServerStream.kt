package app.betterspotify.net

import java.io.IOException
import kotlin.random.Random
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Keeps the event stream of this app alive (port of `frontend/src/events/stream.ts`): watches for silence, answers the
 * pings of the server and checks the stream whenever the app comes back. Main thread only.
 */
class ServerStream(
    private val scope: CoroutineScope,
    private val transport: Transport,
    private val open: () -> Flow<StreamEvent>,
    /** Goes on while the device sleeps. */
    private val clock: () -> Long,
    private val handlers: Handlers,
) {
    interface Handlers {
        fun onEvent(event: StreamEvent)

        /** Whether the app has everything the server knows. */
        fun isCurrent(answer: AliveAnswer): Boolean

        /** The server refused the login. */
        fun onLoggedOut()
        fun onTrouble()
    }

    private var reader: Job? = null
    private var watcher: Job? = null
    private var reopening: Job? = null

    /** Tells the connections apart: what an earlier one still does is ignored. */
    private var generation = 0
    private var streamId: String? = null
    private var lastEventAt = 0L
    private var lastWakeAt = Long.MIN_VALUE / 2
    private var errors = 0

    val running: Boolean get() = watcher != null

    fun start() {
        if (running) return
        connect()
        watcher = scope.launch {
            while (true) {
                delay(WATCH_MS)
                if (reopening == null && silent) connect()
            }
        }
    }

    fun stop() {
        close()
        watcher?.cancel()
        watcher = null
    }

    /** The app is in front again or got another network: is the stream still alive? */
    fun wake(newNetwork: Boolean = false) {
        if (!running || clock() - lastWakeAt < WAKE_PAUSE_MS) return
        lastWakeAt = clock()
        if (newNetwork || reader == null || streamId == null || silent) connect() else answer()
    }

    private val silent: Boolean get() = clock() - lastEventAt > SILENCE_MS

    /** Connect again; the first event is the complete current state. */
    private fun connect() {
        close()
        lastEventAt = clock()
        val current = generation
        reader = scope.launch {
            var status: Int? = null
            try {
                open().collect { if (generation == current) receive(it) }
            } catch (e: ApiException) {
                status = e.status
            } catch (_: IOException) {
                // Connect again below.
            }
            if (generation == current) closed(status)
        }
    }

    private fun close() {
        generation += 1
        reader?.cancel()
        reader = null
        reopening?.cancel()
        reopening = null
        streamId = null
    }

    private fun receive(event: StreamEvent) {
        errors = 0
        lastEventAt = clock()
        if (event.type == "sync") streamId = read<SyncEvent>(event)?.streamId
        handlers.onEvent(event)
        if (event.type == "ping") answer()
    }

    private fun closed(status: Int?) {
        if (status == 401) return loggedOut()
        handlers.onTrouble()
        reopenLater()
    }

    private fun loggedOut() {
        stop()
        handlers.onLoggedOut()
    }

    private fun reopenLater() {
        close()
        errors += 1
        val pause = REOPEN_MS[minOf(errors, REOPEN_MS.size) - 1] * Random.nextDouble(0.8, 1.2)
        reopening = scope.launch {
            delay(pause.toLong())
            reopening = null
            connect()
        }
    }

    /** Tell the server that this app runs, and find out whether it missed something. */
    private fun answer() {
        val id = streamId ?: return
        val current = generation
        scope.launch {
            val answer = try {
                transport.request<AliveAnswer>("POST", "/api/events/alive", buildJsonObject { put("stream_id", id) })
            } catch (e: IOException) {
                if (generation != current) return@launch
                when {
                    e is ApiException && e.status == 401 -> loggedOut()
                    e.isTemporary -> closed(null)
                    else -> connect()
                }
                return@launch
            }
            if (generation != current || handlers.isCurrent(answer)) return@launch
            // An event may arrive a moment later than the answer that already counts it.
            delay(CATCH_UP_MS)
            if (generation == current && !handlers.isCurrent(answer)) connect()
        }
    }

    companion object {
        /** The server pings every 20 s. */
        private const val SILENCE_MS = 40_000L
        private const val WATCH_MS = 5000L
        private const val WAKE_PAUSE_MS = 1000L
        private const val CATCH_UP_MS = 1000L
        private val REOPEN_MS = longArrayOf(1000, 2000, 5000, 10_000, 15_000)

        /** null for an event of a newer server. */
        inline fun <reified T> read(event: StreamEvent): T? = try {
            ApiJson.decodeFromString<T>(event.data)
        } catch (_: IllegalArgumentException) {
            null
        }
    }
}

/** What the app knows of the data on the server: a version per topic (port of `frontend/src/events/topics.ts`). */
class KnownVersions {
    private var epoch: String? = null
    private var versions: Map<String, Long> = emptyMap()

    /** The topics that changed while there was no stream; null when the server restarted. */
    fun sync(epoch: String, versions: Map<String, Long>): Set<String>? {
        val before = this.epoch
        val known = this.versions
        this.epoch = epoch
        this.versions = versions
        return when (before) {
            null -> emptySet()
            epoch -> versions.filter { (topic, version) -> known[topic] != version }.keys
            else -> null
        }
    }

    /** [id] of an event: `topic:version`. */
    fun see(id: String) {
        val topic = id.substringBefore(':')
        val version = id.substringAfter(':', "").toLongOrNull() ?: return
        versions = versions + (topic to maxOf(versions[topic] ?: 0, version))
    }

    fun isCurrent(answer: AliveAnswer): Boolean =
        answer.epoch == epoch && answer.versions.all { (topic, version) -> (versions[topic] ?: 0) >= version }
}
