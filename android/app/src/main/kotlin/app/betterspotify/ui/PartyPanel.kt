package app.betterspotify.ui

import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.betterspotify.R
import app.betterspotify.net.Device
import app.betterspotify.net.Party
import app.betterspotify.net.PartySpeaker
import app.betterspotify.net.UserRef
import app.betterspotify.net.escaped
import app.betterspotify.party.QrCode
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** Who is there, who may come and where the music is heard. */
@Composable
fun ColumnScope.PartyPanel(party: Party) {
    val account = LocalAccount.current
    val sync = account.party
    val host = party.host.id == account.me.id
    val people = party.members.size + party.guests.size
    var invites by remember { mutableStateOf(false) }
    var shares by remember { mutableStateOf(false) }
    var asksEnd by remember { mutableStateOf(false) }
    var asksGuests by remember { mutableStateOf(false) }

    fun setOpen(open: Boolean) {
        account.attempt {
            sync.change("PUT", "/privacy", buildJsonObject { put("public", open) })
            if (open) shares = true
        }
    }
    Column(Modifier.fillMaxWidth().hero().padding(16.dp), Arrangement.spacedBy(14.dp)) {
        Column {
            Heading(if (host) text(R.string.party_yours) else text(R.string.party_of, party.host.username))
            Label(if (people == 1) text(R.string.party_alone) else plural(R.plurals.party_people, people), style = Type.second)
        }
        Row(Modifier, Arrangement.spacedBy(10.dp)) {
            QuietButton(text(R.string.party_invite), { invites = true }, icon = Icons.UserPlus)
            if (party.link != null) IconButton(Icons.QrCode, text(R.string.party_show_link), { shares = true }, ground = Role.RAISED)
        }
    }

    PartyHead(R.string.party_speakers)
    if (party.speakers.isEmpty()) Label(text(R.string.party_no_speaker), Modifier.padding(horizontal = 8.dp), Type.second, Role.MUTED)
    val me = party.speakers.find { it.kind == "client" && it.id == account.api.clientId }
    SpeakerRow(text(R.string.this_device), account.settings.deviceName, me, true) { on -> account.attempt { sync.setSpeaking(on) } }
    if (sync.speaking) {
        Label(text(R.string.party_delay), Modifier.padding(horizontal = 8.dp), Type.second)
        OffsetSlider()
        Label(text(R.string.party_delay_note), Modifier.padding(horizontal = 8.dp), Type.second, Role.MUTED)
        QuietButton(text(R.string.party_match), { sync.calibrate(true) }, Modifier.padding(vertical = 6.dp), Icons.AudioLines)
    }
    OtherSpeakers(party, host)

    PartyHead(R.string.party_music)
    CrossfadeSetting(party.crossfadeS, text(R.string.party_crossfade_note), sync::setCrossfade, modifier = Modifier.padding(horizontal = 8.dp))

    PartyHead(R.string.party_people_title)
    fun remove(path: String) {
        account.attempt { sync.change("DELETE", path) }
    }
    for (member in party.members) {
        val isHost = member.id == party.host.id
        Person(member.username, if (isHost) R.string.party_host else null, host && !isHost) { remove("/members/${member.id}") }
    }
    for (guest in party.guests) {
        Person(guest.name ?: text(R.string.guest_anonymous), R.string.party_guest, host) { remove("/guests/${guest.id}") }
    }
    for (user in party.invited) Person(user.username, R.string.party_invited, host) { remove("/members/${user.id}") }
    if (host) {
        SwitchRow(
            text(R.string.party_link), party.link != null,
            { on -> if (on || party.guests.isEmpty()) setOpen(on) else asksGuests = true },
            Modifier.padding(horizontal = 8.dp), text(R.string.party_link_note),
        )
    }
    Row(Modifier.padding(top = 14.dp), Arrangement.spacedBy(10.dp)) {
        if (people > 1 || !host) QuietButton(text(R.string.party_leave), { account.attempt { sync.leave() } })
        if (host) QuietButton(text(R.string.party_end), { asksEnd = true }, danger = true)
    }

    if (invites) InvitePeople(party) { invites = false }
    if (shares && party.link != null) ShareParty(party.link, host) { shares = false }
    if (asksEnd) {
        Confirm(text(R.string.party_end_title), text(R.string.party_end_text), text(R.string.party_end), { asksEnd = false }, danger = true) {
            account.attempt { sync.leave(forAll = true) }
        }
    }
    if (asksGuests) {
        Confirm(text(R.string.party_close_title), text(R.string.party_close_text), text(R.string.party_close), { asksGuests = false }, danger = true) {
            setOpen(false)
        }
    }
    if (party.calibrationAtMs != null && sync.speaking) MatchByEar(party.calibrationAtMs)
}

@Composable
private fun PartyHead(title: Int) = Label(text(title), Modifier.padding(start = 8.dp, top = 16.dp, bottom = 4.dp), Type.second, Role.MUTED)

/** How much earlier this device plays, because it is heard too late. */
@Composable
private fun OffsetSlider() {
    val player = LocalAccount.current.partyPlayer
    var offset by remember { mutableLongStateOf(player.offsetMs) }
    fun set(value: Long) {
        offset = value.coerceIn(-MAX_OFFSET, MAX_OFFSET)
        player.offsetMs = offset
    }
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
        IconButton(Icons.Minus, "-5 ms", { set(offset - 5) })
        LevelSlider(
            offset.toFloat(), { set((it / 5).toLong() * 5) }, text(R.string.party_delay), Modifier.weight(1f),
            -MAX_OFFSET.toFloat()..MAX_OFFSET.toFloat(),
        )
        IconButton(Icons.Plus, "+5 ms", { set(offset + 5) })
        Label("$offset ms", Modifier.widthIn(min = 64.dp), Type.second.tabular, align = TextAlign.End)
    }
}

private const val MAX_OFFSET = 500L

/** Opens on every device that ticks: each one is matched with its own slider. */
@Composable
private fun MatchByEar(startedAt: Double) {
    val account = LocalAccount.current
    // Closing only hides it here: the other devices are not done yet.
    var hidden by remember(startedAt) { mutableStateOf(false) }
    if (hidden) return
    Sheet({ hidden = true }) {
        Column(Modifier.padding(horizontal = 24.dp).padding(bottom = 20.dp), Arrangement.spacedBy(14.dp)) {
            Heading(text(R.string.party_match))
            Label(text(R.string.party_match_text))
            OffsetSlider()
            Label(text(R.string.party_match_tip), style = Type.second, role = Role.MUTED)
            MainButton(text(R.string.done), { account.party.calibrate(false) }, Modifier.fillMaxWidth())
        }
    }
}

/** The other devices of the user, and what others in the party switched on. */
@Composable
private fun OtherSpeakers(party: Party, host: Boolean) {
    val account = LocalAccount.current
    val devices = rememberAnswer<List<Device>>("/api/devices", "devices").value.orEmpty()
    fun speaker(kind: String, id: String) = party.speakers.find { it.kind == kind && it.id == id }
    val mine = devices.filter {
        it.id != account.api.clientId && it.deviceId != account.settings.deviceId &&
            (it.online || speaker(it.kind, it.id) != null)
    }
    val outdated = mine.filterNot(Device::party).map { it.kind to it.id }.toSet()
    val listed = mine.map { it.kind to it.id }.toSet() + ("client" to account.api.clientId)
    val rows = mine.map { PartySpeaker(it.kind, it.id, name = it.name, type = it.type) } +
        party.speakers.filter { (it.kind to it.id) !in listed }
    for (row in rows) {
        val on = speaker(row.kind, row.id)
        val owner = party.members.find { it.id == on?.userId }?.takeIf { it.id != account.me.id }
        val old = on == null && (row.kind to row.id) in outdated
        val note = if (old) text(R.string.party_outdated) else owner?.username
        SpeakerRow(row.name, note, on, !old && (owner == null || host)) { value ->
            account.attempt { account.party.setSpeaker(row.kind, row.id, value) }
        }
    }
}

@Composable
private fun SpeakerRow(name: String, note: String?, speaker: PartySpeaker?, enabled: Boolean, onChange: (Boolean) -> Unit) {
    val account = LocalAccount.current
    SwitchRow(name, speaker != null, onChange, Modifier.padding(horizontal = 8.dp), note, enabled)
    val volume = speaker?.volume
    if (enabled && volume != null) Volume(volume, { account.party.setVolume(speaker, it) })
}

@Composable
private fun Person(name: String, note: Int?, removable: Boolean, remove: () -> Unit) = Row(
    Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(start = 8.dp),
    Arrangement.spacedBy(12.dp),
    Alignment.CenterVertically,
) {
    Glyph(Icons.User, Role.MUTED)
    Label(name, Modifier.weight(1f), Type.title, lines = 1)
    if (note != null) Label(text(note), style = Type.second, role = Role.MUTED)
    if (removable) IconButton(Icons.X, text(R.string.remove), remove, glyph = 18.dp, role = Role.MUTED)
}

@Composable
private fun InvitePeople(party: Party, onClose: () -> Unit) {
    val account = LocalAccount.current
    val users = rememberAnswer<List<UserRef>>("/api/party/users").value
    var chosen by remember { mutableStateOf(emptySet<Long>()) }
    val there = (party.members + party.invited).map(UserRef::id).toSet()
    Sheet(onClose) {
        Heading(text(R.string.party_invite), Modifier.padding(horizontal = 24.dp, vertical = 8.dp))
        if (users?.isEmpty() == true) Label(text(R.string.party_nobody), Modifier.padding(24.dp), role = Role.MUTED)
        LazyColumn(Modifier.weight(1f, fill = false)) {
            items(users.orEmpty(), UserRef::id) { user ->
                val invited = user.id in there
                val on = user.id in chosen
                MenuItem(Icons.User, user.username, { chosen = if (on) chosen - user.id else chosen + user.id }, !invited) {
                    if (invited) Label(text(R.string.party_invited), style = Type.second, role = Role.MUTED)
                    else Glyph(if (on) Icons.SquareCheck else Icons.Square, if (on) Role.ACCENT else Role.MUTED)
                }
            }
        }
        MainButton(
            text(R.string.party_invite_send),
            {
                onClose()
                account.attempt {
                    account.party.change("POST", "/invitations", buildJsonObject { putJsonArray("user_ids") { chosen.forEach { add(it) } } })
                }
            },
            Modifier.fillMaxWidth().padding(24.dp, 12.dp), enabled = chosen.isNotEmpty(),
        )
    }
}

/** The address for guests as a QR code and a link. */
@Composable
private fun ShareParty(link: String, host: Boolean, onClose: () -> Unit) {
    val account = LocalAccount.current
    val context = LocalContext.current
    val url = "${account.settings.server}/party/${escaped(link)}"
    Sheet(onClose) {
        Column(
            Modifier.fillMaxWidth().padding(horizontal = 24.dp).padding(bottom = 20.dp),
            Arrangement.spacedBy(14.dp),
            Alignment.CenterHorizontally,
        ) {
            Heading(text(R.string.party_link))
            Label(text(R.string.party_link_text), style = Type.second, role = Role.MUTED, align = TextAlign.Center)
            val code = remember(url) { QrCode.of(url) }
            val label = text(R.string.party_show_link)
            // Always dark on white: not every camera reads it the other way round.
            Spacer(
                Modifier.widthIn(max = 260.dp).fillMaxWidth().aspectRatio(1f).semantics { contentDescription = label }.drawBehind {
                    drawRoundRect(Color.White, cornerRadius = androidx.compose.ui.geometry.CornerRadius(24.dp.toPx()))
                    val cell = size.width / (code.size + 8)
                    for (y in 0 until code.size) for (x in 0 until code.size) {
                        if (code[x, y]) drawRect(Color.Black, Offset((x + 4) * cell, (y + 4) * cell), Size(cell + 0.6f, cell + 0.6f))
                    }
                },
            )
            Label(url, style = Type.second, align = TextAlign.Center)
            MainButton(
                text(R.string.share),
                {
                    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, url)
                    context.startActivity(Intent.createChooser(send, null))
                },
                icon = Icons.Share2,
            )
            if (host) {
                QuietButton(text(R.string.party_new_link), {
                    account.attempt {
                        account.party.change("PUT", "/privacy", buildJsonObject {
                            put("public", true)
                            put("renew", true)
                        })
                    }
                })
                Label(text(R.string.party_new_link_note), style = Type.second, role = Role.MUTED, align = TextAlign.Center)
            }
        }
    }
}

/** In the list of the devices: invitations of others, and the start of an own party. */
@Composable
fun PartyEntrance() {
    val account = LocalAccount.current
    var asks by remember { mutableStateOf(false) }
    if (account.party.view == null) return
    for (invitation in account.party.invitations) {
        Column(Modifier.fillMaxWidth().padding(top = 8.dp).hero().padding(16.dp), Arrangement.spacedBy(12.dp)) {
            Label(text(R.string.party_invites_you, invitation.host.username), style = Type.title)
            Row(Modifier, Arrangement.spacedBy(10.dp)) {
                MainButton(text(R.string.party_join), { account.attempt { account.party.accept(invitation) } })
                QuietButton(text(R.string.party_decline), { account.attempt { account.party.decline(invitation) } })
            }
        }
    }
    QuietButton(text(R.string.party_start), { asks = true }, Modifier.fillMaxWidth().padding(top = 12.dp), Icons.PartyPopper)
    if (!asks) return
    fun start(open: Boolean) {
        asks = false
        account.attempt { account.party.start(open) }
    }
    Sheet({ asks = false }) {
        Column(Modifier.padding(horizontal = 24.dp).padding(bottom = 20.dp), Arrangement.spacedBy(12.dp)) {
            Heading(text(R.string.party_start))
            Label(text(R.string.party_start_text), role = Role.MUTED)
            MainButton(text(R.string.party_start_closed), { start(false) }, Modifier.fillMaxWidth())
            QuietButton(text(R.string.party_start_open), { start(true) }, Modifier.fillMaxWidth())
        }
    }
}

/** An invitation shows up wherever the user is. Later it is still in the list of the devices. */
@Composable
fun InvitationAlert() {
    val account = LocalAccount.current
    var seen by remember { mutableStateOf(emptySet<String>()) }
    val invitation = account.party.invitations.firstOrNull { it.partyId !in seen } ?: return
    fun close() {
        seen = seen + invitation.partyId
    }
    Sheet(::close) {
        Column(Modifier.padding(horizontal = 24.dp).padding(bottom = 20.dp), Arrangement.spacedBy(12.dp)) {
            Heading(text(R.string.party_invites_you, invitation.host.username))
            MainButton(text(R.string.party_join), {
                close()
                account.attempt { account.party.accept(invitation) }
            }, Modifier.fillMaxWidth())
            QuietButton(text(R.string.party_decline), {
                close()
                account.attempt { account.party.decline(invitation) }
            }, Modifier.fillMaxWidth())
        }
    }
}
