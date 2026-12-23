package app.betterspotify.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import app.betterspotify.App
import app.betterspotify.R
import app.betterspotify.errorText
import java.io.IOException
import kotlinx.coroutines.launch

/** Two steps, like in all apps: which server, then which user. */
@Composable
fun LoginScreen(app: App) = AppTheme("honey", "system", null) {
    Box(Modifier.fillMaxSize().ground(Role.CANVAS).safeDrawingPadding().imePadding(), Alignment.TopCenter) {
        Column(
            Modifier.verticalScroll(rememberScrollState()).widthIn(max = 440.dp).padding(24.dp).padding(top = 40.dp),
            Arrangement.spacedBy(28.dp),
        ) {
            Heading("betterspotify")
            AnimatedContent(app.server, transitionSpec = {
                val way = if (targetState == null) -1 else 1
                (slideInHorizontally { way * it / 3 } + fadeIn()) togetherWith (slideOutHorizontally { -way * it / 3 } + fadeOut())
            }, label = "step") { server -> if (server == null) ServerStep(app) else UserStep(app, server) }
        }
    }
}

@Composable
private fun StepHead(step: Int, title: String, note: String) = Column(Modifier, Arrangement.spacedBy(8.dp)) {
    Row(Modifier, Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
        for (number in 1..2) Spacer(Modifier.size(24.dp, 4.dp).ground(if (number <= step) Role.ACCENT else Role.RAISED, Shapes.round))
        Label(text(R.string.setup_step, step), Modifier.padding(start = 6.dp), Type.second, Role.MUTED)
    }
    Heading(title, style = Type.page)
    Label(note, role = Role.MUTED)
}

/** Runs a step: busy meanwhile, and says what went wrong. */
private class Step(private val app: App, private val launch: (suspend () -> Unit) -> Unit) {
    var busy by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    fun run(work: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = null
        launch {
            try {
                work()
            } catch (e: IOException) {
                error = app.errorText(e)
            } finally {
                busy = false
            }
        }
    }
}

@Composable
private fun rememberStep(app: App): Step {
    val scope = rememberCoroutineScope()
    return remember { Step(app) { scope.launch { it() } } }
}

@Composable
private fun ServerStep(app: App) = Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(14.dp)) {
    var address by rememberSaveable { mutableStateOf(app.settings.server.orEmpty()) }
    val step = rememberStep(app)
    fun connect() = step.run { app.connect(address) }
    StepHead(1, text(R.string.setup_title), text(R.string.setup_text))
    Field(
        address, { address = it }, "music.example.ts.net", Modifier.fillMaxWidth(),
        keyboard = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go), onDone = { connect() },
    )
    step.error?.let { Label(it, role = Role.DANGER) }
    MainButton(text(R.string.setup_next), ::connect, Modifier.fillMaxWidth(), enabled = address.isNotBlank(), busy = step.busy)
}

@Composable
private fun UserStep(app: App, server: String) = Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(14.dp)) {
    var username by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var visible by remember { mutableStateOf(false) }
    val step = rememberStep(app)
    val filled = username.isNotBlank() && password.isNotEmpty()
    fun logIn() {
        if (filled) step.run { app.logIn(username.trim(), password) }
    }
    StepHead(2, text(R.string.login_title), text(R.string.login_text))
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Label(text(R.string.server), style = Type.title)
            Label(server.substringAfter("://"), style = Type.second, role = Role.MUTED, lines = 1)
        }
        QuietButton(text(R.string.change), app::askForServer, enabled = !step.busy)
    }
    Field(
        username, { username = it }, text(R.string.username), Modifier.fillMaxWidth().semantics { contentType = ContentType.Username },
        keyboard = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Next),
        onDone = null,
    )
    Field(
        password, { password = it }, text(R.string.password), Modifier.fillMaxWidth().semantics { contentType = ContentType.Password },
        keyboard = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password, imeAction = ImeAction.Go),
        onDone = { logIn() },
        transformation = if (visible) VisualTransformation.None else PasswordVisualTransformation(),
    ) {
        IconButton(if (visible) Icons.EyeOff else Icons.Eye, text(if (visible) R.string.password_hide else R.string.password_show), { visible = !visible }, role = Role.MUTED)
    }
    val message = step.error ?: if (app.loggedOut) text(R.string.logged_out) else null
    if (message != null) Label(message, role = Role.DANGER)
    MainButton(text(R.string.log_in), ::logIn, Modifier.fillMaxWidth(), enabled = filled, busy = step.busy)
}
