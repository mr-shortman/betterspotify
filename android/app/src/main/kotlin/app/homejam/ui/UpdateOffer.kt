package app.homejam.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.homejam.R
import app.homejam.net.AndroidApp
import app.homejam.update.AppUpdate

/** A new version and the button that installs it; on the home page it can be hidden. */
@Composable
fun UpdateOffer(update: AppUpdate, offer: AndroidApp, onHide: (() -> Unit)? = null) = Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp)) {
    val state = update.state
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        Label(text(R.string.update_title, offer.versionName), Modifier.weight(1f), Type.title)
        if (onHide != null && !update.isBusy) IconButton(Icons.CircleX, text(R.string.update_hide), onHide, role = Role.MUTED)
    }
    Label(
        text(if (state is AppUpdate.State.Failed) state.text else if (update.isAllowed) R.string.update_note else R.string.update_permission_note),
        style = Type.second, role = if (state is AppUpdate.State.Failed) Role.DANGER else Role.MUTED,
    )
    MainButton(
        when (state) {
            is AppUpdate.State.Loading -> text(R.string.update_loading, state.percent)
            is AppUpdate.State.Installing if update.isBusy -> text(R.string.update_installing)
            else -> text(R.string.update_do)
        },
        update::start, Modifier.fillMaxWidth(), Icons.ArrowDownToLine, LocalAccount.current.connectivity.online, update.isBusy,
    )
}

/** Looks for a new version now. */
@Composable
fun UpdateCheck(update: AppUpdate) {
    val account = LocalAccount.current
    var checks by remember { mutableStateOf(false) }
    QuietButton(text(R.string.update_check), {
        checks = true
        account.attempt(undo = { checks = false }) {
            update.check()
            checks = false
            if (update.offer == null) account.say(R.string.update_none)
        }
    }, Modifier.fillMaxWidth(), Icons.RotateCw, account.connectivity.online && !checks)
}
