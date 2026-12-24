package app.homejam.net

import java.io.IOException
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.channels.trySendBlocking
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.serializer
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.BufferedSource

/** For the files of this app. */
val AppJson = Json {
    ignoreUnknownKeys = true
    encodeDefaults = true
}

/** The server answered with an error; `code` is one of the error codes of the server. Every other [IOException] means no connection. */
class ApiException(val status: Int, val code: String) : IOException("$status $code")

/** `scheme://host[:port]` of what the user typed, https unless something else is given; null when it is no address. */
fun originOf(input: String): String? {
    val text = input.trim()
    if (text.isEmpty()) return null
    val url = (if ("://" in text) text else "https://$text").toHttpUrlOrNull() ?: return null
    return url.newBuilder().encodedPath("/").query(null).fragment(null).username("").password("").build()
        .toString().removeSuffix("/")
}

/** The offline mode is on. For everything that asks the server it is the same as having no connection. */
class OfflineModeException : IOException("The offline mode is on")

/** Nobody knows whether a request like this one would work a moment later: the server was not reached or could not answer. */
val Throwable.isTemporary: Boolean get() = this is IOException && (this !is ApiException || status >= 500)

/** `id` is `topic:version` when the event belongs to a topic. */
data class StreamEvent(val type: String, val data: String, val id: String = "")

/** What the player needs of the server; tests replace it. */
interface Transport {
    suspend fun send(method: String, path: String, body: JsonObject? = null): String
}

suspend inline fun <reified T> Transport.get(path: String): T = decode(serializer(), send("GET", path))

suspend inline fun <reified T> Transport.request(method: String, path: String, body: JsonObject? = null): T =
    decode(serializer(), send(method, path, body))

/** Escapes a value for a query or a path segment. */
fun escaped(value: String): String = URLEncoder.encode(value, "UTF-8").replace("+", "%20")

/** Paths of files that belong to a track. */
object MediaPath {
    /** `v` changes with the source of the track, so an old copy is never used. */
    fun stream(trackId: Long, youtubeId: String, lossless: Boolean = false): String {
        val path = if (lossless) "stream.flac" else "stream"
        return "/api/tracks/$trackId/$path?v=${escaped(youtubeId)}"
    }

    fun cover(coverId: String, size: Int) = "/api/covers/${escaped(coverId)}?size=$size"

    /** To choose one: also what came with the audio of a track that shows another one. */
    fun coverChoice(coverId: String) = cover(coverId, 120) + "&original=true"
}

/**
 * Requests to the server with the token of this login. It goes only to [origin], redirects are not followed. Every request
 * of the app goes through [client], so [offline] stops all of them.
 */
class Api(
    private val origin: () -> String?,
    private val token: () -> String?,
    val clientId: String,
    private val offline: () -> Boolean = { false },
) : Transport {
    private val login = Interceptor { chain ->
        if (offline()) throw OfflineModeException()
        val request = chain.request()
        val own = origin()
        if (own == null || originOf(request.url.toString()) != own) return@Interceptor chain.proceed(request)
        val builder = request.newBuilder().header("X-Client-Id", clientId)
        token()?.let { builder.header("Authorization", "Bearer $it") }
        chain.proceed(builder.build())
    }

    val client: OkHttpClient = OkHttpClient.Builder()
        .addInterceptor(login)
        .followRedirects(false)
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build()

    /** The player sends one request after the other; one on a dead connection must not hold up the rest. */
    private val short = client.newBuilder().callTimeout(10, TimeUnit.SECONDS).build()
    private val requests = client.newBuilder().readTimeout(30, TimeUnit.SECONDS).callTimeout(60, TimeUnit.SECONDS).build()

    /** The server first asks YouTube Music for the tracks of every release, a few per second. */
    private val collecting = client.newBuilder().readTimeout(180, TimeUnit.SECONDS).callTimeout(200, TimeUnit.SECONDS).build()
    private val finder = client.newBuilder().followRedirects(true).callTimeout(10, TimeUnit.SECONDS).build()
    private val probes = client.newBuilder().callTimeout(5, TimeUnit.SECONDS).build()

    /** The server pings every 20 s; 40 s of silence mean that the connection is dead. */
    private val streams = client.newBuilder().readTimeout(SILENCE_S, TimeUnit.SECONDS).build()

    /** Also the ones that run for long: the music, downloads and the event stream. */
    fun cancelAll() = client.dispatcher.cancelAll()

    fun url(path: String): String = (origin() ?: throw IOException("No server")) + path

    override suspend fun send(method: String, path: String, body: JsonObject?): String {
        val payload = when {
            body != null -> body.toString().toRequestBody(JSON_TYPE)
            method == "GET" -> null
            else -> ByteArray(0).toRequestBody()
        }
        val request = Request.Builder().url(url(path)).method(method, payload).build()
        val client = when {
            path.startsWith("/api/player") || path.startsWith("/api/events") -> short
            path.startsWith("/api/ytmusic/") && path.endsWith("/import") -> collecting
            else -> requests
        }
        return client.newCall(request).await(::answerOf)
    }

    /** Sends a picture as the field `file` of a form. */
    suspend fun upload(path: String, jpeg: ByteArray): String {
        val form = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("file", "cover.jpg", jpeg.toRequestBody("image/jpeg".toMediaType())).build()
        return requests.newCall(Request.Builder().url(url(path)).post(form).build()).await(::answerOf)
    }

    private fun answerOf(response: Response): String {
        val text = response.body.string()
        if (!response.isSuccessful) throw ApiException(response.code, errorCode(text))
        return text
    }

    /** Whether the server answers at all, no matter what about. */
    suspend fun isReachable(at: String? = null): Boolean = try {
        val request = Request.Builder().url((at ?: url("")) + "/api/health").build()
        probes.newCall(request).await { it.isSuccessful }
    } catch (_: IOException) {
        false
    }

    /** Server-Sent Events until the server closes the stream; throws when the connection breaks. */
    fun events(path: String): Flow<StreamEvent> = callbackFlow {
        val call = streams.newCall(Request.Builder().url(url(path)).header("Accept", "text/event-stream").build())
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                close(e)
            }

            override fun onResponse(call: Call, response: Response) {
                try {
                    response.use {
                        if (!it.isSuccessful) throw ApiException(it.code, errorCode(it.body.string()))
                        readEvents(it.body.source()) { event -> trySendBlocking(event) }
                    }
                    close()
                } catch (e: IOException) {
                    close(e)
                }
            }
        })
        awaitClose { call.cancel() }
    }

    /**
     * The server behind what somebody typed, once it has answered. After a redirect, for example from http to https, it is
     * the one that really answers: a login would not survive the redirect.
     */
    suspend fun findServer(address: String): String {
        val server = originOf(address) ?: throw ApiException(400, "invalid_server")
        val request = Request.Builder().url("$server/api/health").build()
        return try {
            finder.newCall(request).await { response ->
                val status = if (response.isSuccessful) healthOf(response.body.string()) else null
                if (status == "ok") originOf(response.request.url.toString()) else null
            }
        } catch (_: IOException) {
            null
        } ?: throw ApiException(404, "no_server")
    }

    private fun healthOf(text: String): String? = try {
        AppJson.parseToJsonElement(text).jsonObject["status"]?.jsonPrimitive?.content
    } catch (_: IllegalArgumentException) {
        null
    }

    private fun errorCode(text: String): String = try {
        AppJson.parseToJsonElement(text).jsonObject["error"]?.jsonObject?.get("code")?.jsonPrimitive?.content
    } catch (_: IllegalArgumentException) {
        null
    } ?: "http_error"

    companion object {
        private val JSON_TYPE = "application/json".toMediaType()
        private const val SILENCE_S = 40L
    }
}

/** Runs the call and hands the answer to [read] on a thread of OkHttp; cancelling the coroutine cancels the call. */
suspend fun <T> Call.await(read: (Response) -> T): T = suspendCancellableCoroutine { continuation ->
    continuation.invokeOnCancellation { cancel() }
    enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) = continuation.resumeWithException(e)

        override fun onResponse(call: Call, response: Response) {
            val result = runCatching { response.use(read) }
            result.fold({ continuation.resume(it) }, {
                continuation.resumeWithException(it as? IOException ?: IOException(it))
            })
        }
    })
}

/** Events of a `text/event-stream` until it ends. */
fun readEvents(source: BufferedSource, emit: (StreamEvent) -> Unit) {
    var type = "message"
    var id = ""
    val data = StringBuilder()
    while (true) {
        val line = source.readUtf8Line() ?: return
        when {
            line.isEmpty() -> {
                if (data.isNotEmpty()) emit(StreamEvent(type, data.toString().removeSuffix("\n"), id))
                type = "message"
                data.clear()
            }
            line.startsWith("event:") -> type = line.substring(6).trim()
            line.startsWith("id:") -> id = line.substring(3).trim()
            line.startsWith("data:") -> data.append(line.substring(5).removePrefix(" ")).append('\n')
        }
    }
}
