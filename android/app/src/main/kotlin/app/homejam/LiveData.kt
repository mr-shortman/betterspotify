package app.homejam

import androidx.compose.runtime.mutableStateMapOf
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Counts the changes of every topic of the server, so that pages load again. Main thread only. */
class LiveData(private val scope: CoroutineScope) {
    private val counts = mutableStateMapOf<String, Int>()
    private val waiting = mutableSetOf<String>()
    private var job: Job? = null

    fun count(topics: Collection<String>): Int = topics.sumOf { counts[it] ?: 0 }

    /** An import changes many things at once; pages load at most twice a second. */
    fun bump(topics: Collection<String>) {
        waiting += topics
        if (job != null || waiting.isEmpty()) return
        job = scope.launch {
            delay(PAUSE_MS)
            for (topic in waiting) counts[topic] = (counts[topic] ?: 0) + 1
            waiting.clear()
            job = null
        }
    }

    fun bump(topic: String) = bump(listOf(topic))

    companion object {
        val ALL = setOf("library", "playlists", "likes", "history", "me", "devices", "jobs", "radio")
        private const val PAUSE_MS = 500L
    }
}
