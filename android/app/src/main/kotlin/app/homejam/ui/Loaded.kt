package app.homejam.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import app.homejam.Account
import app.homejam.R
import app.homejam.errorText
import app.homejam.net.ApiException
import app.homejam.net.decode
import app.homejam.net.isTemporary
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.serializer

/** The answer to a GET request, kept up to date. It contains what the user changed and the server does not know yet. */
class Answer<T>(private val account: Account, private val asked: String, private val serializer: KSerializer<T>) {
    @Suppress("UNCHECKED_CAST")
    var value by mutableStateOf(account.answers.values.get(asked) as T?)
        private set
    var error by mutableStateOf<IOException?>(null)
        private set

    private suspend fun take(path: String, text: String?) {
        val new = withContext(Dispatchers.Default) {
            decode(serializer, account.changes.complete(path, text) ?: throw ApiException(404, "playlist_not_found"))
        }
        if (new != value) value = new
        error = null
        account.answers.values.put(asked, new as Any)
    }

    /** At once what was there last time, then the current one. After trouble with the connection it tries again by itself. */
    suspend fun load(again: Boolean) {
        val path = account.changes.realPath(asked)
        if (account.changes.isLocal(path)) {
            try {
                take(path, null)
            } catch (e: ApiException) {
                value = null
                error = e
            }
            return
        }
        if (value == null) {
            account.answers.read(path)?.let {
                try {
                    take(path, it)
                } catch (_: ApiException) {
                    // Of an older version of the app.
                }
            }
        }
        var pause = Account.FIRST_PAUSE_MS
        while (true) {
            if (!account.connectivity.online) {
                val here = account.offlineAnswer(path)
                if (here != null) {
                    try {
                        return take(path, here)
                    } catch (e: ApiException) {
                        // Deleted on this device.
                        value = null
                        error = e
                        return
                    }
                }
            }
            try {
                val text = account.api.send("GET", path)
                take(path, text)
                account.answers.write(path, text)
                return
            } catch (e: IOException) {
                // What is gone on the server must not stay on the screen.
                if ((e as? ApiException)?.status == 404) value = null
                error = e
                if (!again || !e.isTemporary || account.connectivity.offlineMode) return
            }
            account.connectivity.check()
            delay(pause)
            pause = minOf(pause * 2, Account.MAX_PAUSE_MS)
        }
    }
}

@Composable
inline fun <reified T> rememberAnswer(path: String, vararg topics: String): Answer<T> = rememberAnswer(path, serializer(), topics.toList())

/** Loads again when one of its topics changes on the server. */
@Composable
fun <T> rememberAnswer(path: String, serializer: KSerializer<T>, topics: List<String>, attempt: Int = 0): Answer<T> {
    val account = LocalAccount.current
    val answer = remember(path) { Answer(account, path, serializer) }
    LaunchedEffect(answer, account.live.count(topics), account.connectivity.online, attempt) { answer.load(again = true) }
    return answer
}

@Composable
inline fun <reified T> Loaded(
    path: String,
    vararg topics: String,
    noinline content: @Composable (T) -> Unit,
) = Loaded(path, serializer(), topics.toList(), content)

/** A page made of one answer: with a spinner before it is there, a way out of trouble, and pulling down to load again. */
@Composable
fun <T> Loaded(path: String, serializer: KSerializer<T>, topics: List<String>, content: @Composable (T) -> Unit) {
    var attempt by remember { mutableIntStateOf(0) }
    val answer = rememberAnswer(path, serializer, topics, attempt)
    var pulled by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val state = rememberPullToRefreshState()
    PullToRefreshBox(
        pulled,
        onRefresh = {
            pulled = true
            scope.launch {
                answer.load(again = false)
                pulled = false
            }
        },
        Modifier.fillMaxSize(),
        state,
        indicator = {
            PullToRefreshDefaults.Indicator(
                state, pulled, Modifier.align(Alignment.TopCenter).padding(top = LocalInsets.current.top),
                containerColor = MaterialTheme.colorScheme.surfaceVariant, color = MaterialTheme.colorScheme.primary,
            )
        },
    ) {
        val value = answer.value
        val error = answer.error
        when {
            value != null -> content(value)
            error != null -> Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), Alignment.Center) {
                Notice(Icons.TriangleAlert, LocalContext.current.errorText(error)) {
                    QuietButton(text(R.string.again), { attempt += 1 })
                }
            }
            else -> Box(Modifier.fillMaxSize(), Alignment.Center) { Spinner() }
        }
    }
}
