package app.betterspotify

import android.util.LruCache
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** The last answer to every request that fills a page: pages open at once, and also without a connection. */
class AnswerCache(private val folder: File) {
    private val memory = object : LruCache<String, String>(MAX_CHARS) {
        override fun sizeOf(key: String, value: String) = value.length
    }

    private fun file(path: String): File {
        val hash = MessageDigest.getInstance("SHA-256").digest(path.toByteArray())
        return File(folder, hash.joinToString("") { "%02x".format(it) })
    }

    suspend fun read(path: String): String? = memory.get(path) ?: withContext(Dispatchers.IO) {
        try {
            file(path).takeIf(File::exists)?.readText()
        } catch (_: IOException) {
            null
        }
    }?.also { memory.put(path, it) }

    suspend fun write(path: String, answer: String) {
        if (memory.put(path, answer) == answer) return
        withContext(Dispatchers.IO) {
            try {
                folder.mkdirs()
                val part = File.createTempFile("part", null, folder)
                part.writeText(answer)
                part.renameTo(file(path))
            } catch (_: IOException) {
                // The device is full; the page loads again next time.
            }
        }
    }

    /** What the pages shown last made of their answers, so that going back shows them without a pause. */
    val values = LruCache<String, Any>(MAX_VALUES)

    fun clear() {
        values.evictAll()
        memory.evictAll()
        folder.deleteRecursively()
    }

    private companion object {
        const val MAX_VALUES = 24
        const val MAX_CHARS = 4_000_000
    }
}
