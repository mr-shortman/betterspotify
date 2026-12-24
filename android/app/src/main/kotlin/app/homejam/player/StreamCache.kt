package app.homejam.player

import android.content.Context
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import java.io.File

/**
 * What was streamed stays on the device, so hearing a song again needs no data. The songs not heard for the longest time go
 * first, and Android may empty the folder when it needs the room. Not a download: the offline mode does not use it.
 */
@OptIn(UnstableApi::class)
class StreamCache(private val context: Context) {
    /** Reads its index when it is used first, so never on the main thread. */
    private val cache by lazy {
        SimpleCache(File(context.cacheDir, "songs"), LeastRecentlyUsedCacheEvictor(MAX_BYTES), StandaloneDatabaseProvider(context))
    }

    /** [server] behind the cache. */
    fun over(server: DataSource.Factory): DataSource.Factory {
        val factory by lazy {
            CacheDataSource.Factory()
                .setCache(cache)
                .setCacheKeyFactory(::key)
                .setUpstreamDataSourceFactory(server)
                // Without room on the device the music goes on. Never FLAG_BLOCK_ON_CACHE: during a crossfade two players may
                // read the same song, and the second one would wait for the first.
                .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
        }
        return DataSource.Factory { factory.createDataSource() }
    }

    /** The id changes with the audio, so what is here never gets old. */
    private fun key(spec: DataSpec): String {
        val id = spec.uri.getQueryParameter("v") ?: return spec.uri.toString()
        return if (spec.uri.lastPathSegment == "stream.flac") "flac:$id" else id
    }

    /** False when nothing of it was here. */
    fun remove(youtubeId: String): Boolean {
        val found = cache.getCachedSpans(youtubeId).isNotEmpty() || cache.getCachedSpans("flac:$youtubeId").isNotEmpty()
        cache.removeResource(youtubeId)
        cache.removeResource("flac:$youtubeId")
        return found
    }

    /** Private songs may be among them, so nothing stays for the next user. */
    fun clear() = cache.keys.forEach(cache::removeResource)

    private companion object {
        const val MAX_BYTES = 1024L * 1024 * 1024
    }
}
