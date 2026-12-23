package app.betterspotify.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import app.betterspotify.R
import app.betterspotify.net.Device
import app.betterspotify.player.PlayerRole

fun deviceIcon(type: String): ImageVector = when (type) {
    "phone" -> Icons.Smartphone
    "tablet" -> Icons.Tablet
    "desktop" -> Icons.Laptop
    "cast" -> Icons.Cast
    "player" -> Icons.MonitorSpeaker
    else -> Icons.Speaker
}

/** Where the music plays; during a party its speakers and people take this place. */
@Composable
fun DevicesSheet(onClose: () -> Unit) = Sheet(onClose, whole = true) {
    val account = LocalAccount.current
    val party = account.party.party
    Column(
        Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 24.dp),
        Arrangement.spacedBy(6.dp),
    ) {
        if (party != null) {
            PartyPanel(party)
            return@Column
        }
        Heading(text(R.string.devices), Modifier.padding(horizontal = 8.dp, vertical = 8.dp))
        Devices(onClose)
        PartyEntrance()
    }
}

@Composable
private fun Devices(onClose: () -> Unit) {
    val account = LocalAccount.current
    val player = account.player
    val target = player.target
    val devices = rememberAnswer<List<Device>>("/api/devices", "devices").value.orEmpty()
    fun move(run: suspend () -> Unit) {
        onClose()
        account.attempt(run = run)
    }
    val local = player.role == PlayerRole.LOCAL
    DeviceRow(account.settings.deviceName, text(R.string.this_device), Icons.Smartphone, local, true) {
        if (!local) move { account.sync.transferHere() }
    }
    if (local) Volume(player.volume, account.sync::setVolume)
    for (device in devices) {
        // This app once more, or an earlier start of it.
        if (device.id == account.api.clientId || device.deviceId == account.settings.deviceId) continue
        val active = !local && target?.id == device.id
        val note = if (device.online) null else text(R.string.not_reachable)
        DeviceRow(device.name, note, deviceIcon(device.type), active, device.online) {
            if (!active) move { account.sync.transfer(device.kind, device.id) }
        }
        val volume = target?.volume
        if (active && volume != null) Volume(volume, account.sync::setVolume)
    }
    if (devices.none { it.id != account.api.clientId && it.deviceId != account.settings.deviceId }) {
        Label(text(R.string.devices_note), Modifier.padding(8.dp), Type.second, Role.MUTED)
    }
}

@Composable
private fun DeviceRow(name: String, note: String?, icon: ImageVector, active: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val base = Modifier.fillMaxWidth().alpha(if (enabled) 1f else 0.45f).clip(Shapes.card)
    Row(
        (if (active) base.hero(Shapes.card) else base).tap(enabled, onClick = onClick)
            .heightIn(min = 64.dp).padding(horizontal = 16.dp, vertical = 8.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        Glyph(icon, Role.TEXT, size = 24.dp)
        Column(Modifier.weight(1f)) {
            Label(name, style = Type.title, lines = 1)
            if (note != null) Label(note, style = Type.second, role = Role.MUTED, lines = 1)
        }
        if (active) PlayingBars(LocalAccount.current.player.isPlaying)
    }
}

@Composable
fun Volume(volume: Float, onChange: (Float) -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    // Where the finger is: the answer of a speaker comes a little later.
    var dragged by remember { mutableStateOf<Float?>(null) }
    Row(modifier.fillMaxWidth().padding(horizontal = 16.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        Glyph(Icons.Volume1, Role.MUTED, size = 20.dp)
        LevelSlider(
            dragged ?: volume,
            {
                dragged = it
                onChange(it)
            },
            text(R.string.volume), Modifier.weight(1f), enabled = enabled, onDone = { dragged = null },
        )
        Glyph(Icons.Volume2, Role.MUTED, size = 20.dp)
    }
}
