package app.betterspotify.session

import app.betterspotify.net.AppJson
import app.betterspotify.net.StreamEvent
import java.io.IOException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
private data class StreamStart(@SerialName("stream_id") val streamId: String)

private val RECONNECT_MS = longArrayOf(1000, 2000, 5000, 10_000, 15_000)

/** The events of the server, over and over again. [onPing] gets the id of the stream that wants an answer. */
suspend fun followEvents(open: () -> Flow<StreamEvent>, onPing: (String) -> Unit, onEvent: (StreamEvent) -> Unit) {
    var failures = 0
    while (true) {
        var streamId: String? = null
        try {
            open().collect { event ->
                failures = 0
                if (event.type == "sync") streamId = AppJson.decodeFromString<StreamStart>(event.data).streamId
                val id = streamId
                if (event.type == "ping" && id != null) onPing(id)
                onEvent(event)
            }
        } catch (_: IOException) {
            // Connect again below.
        } catch (_: IllegalArgumentException) {
            // An event of a newer server.
        }
        delay(RECONNECT_MS[minOf(failures, RECONNECT_MS.lastIndex)])
        failures += 1
    }
}
