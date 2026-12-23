package app.betterspotify.net

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Whether the server is reachable. A failed request asks; while it is not, this keeps asking. Main thread only. */
class Connectivity(
    private val scope: CoroutineScope,
    offlineMode: Boolean = false,
    private val probe: suspend () -> Boolean,
) {
    /** The user wants this device to use no network. */
    var offlineMode by mutableStateOf(offlineMode)
        private set

    /** False in the offline mode as well. */
    var online by mutableStateOf(!offlineMode)
        private set

    private val listeners = mutableListOf<(Boolean) -> Unit>()
    private var running: Deferred<Boolean>? = null
    private var retrying: Job? = null

    fun onChange(listener: (Boolean) -> Unit) {
        listeners += listener
    }

    /** Off, the next probe says whether the server is there. */
    fun switchOfflineMode(on: Boolean) {
        if (on == offlineMode) return
        offlineMode = on
        if (!on) {
            scope.launch { check() }
            return
        }
        retrying?.cancel()
        retrying = null
        tell(false)
    }

    suspend fun check(): Boolean {
        if (offlineMode) return false
        running?.let { return it.await() }
        val task = scope.async { probe() }
        running = task
        val result = try {
            task.await()
        } finally {
            running = null
        }
        // The mode may have come on meanwhile.
        if (offlineMode) return false
        if (result) {
            retrying?.cancel()
            retrying = null
        } else if (retrying == null) {
            retrying = scope.launch {
                do delay(RETRY_MS) while (!check())
            }
        }
        tell(result)
        return result
    }

    private fun tell(value: Boolean) {
        if (value == online) return
        online = value
        for (listener in listeners.toList()) listener(value)
    }

    fun stop() {
        retrying?.cancel()
        retrying = null
        listeners.clear()
    }

    companion object {
        const val RETRY_MS = 5000L
    }
}
