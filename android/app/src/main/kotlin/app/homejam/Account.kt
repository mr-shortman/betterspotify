package app.homejam

import android.net.ConnectivityManager
import android.net.Network
import android.os.SystemClock
import androidx.annotation.StringRes
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.homejam.net.AliveAnswer
import app.homejam.net.ApiJson
import app.homejam.net.ChangedEvent
import app.homejam.net.Connectivity
import app.homejam.net.CoverColor
import app.homejam.net.KnownVersions
import app.homejam.net.Me
import app.homejam.net.PartyView
import app.homejam.net.PlayerContext
import app.homejam.net.PlayerSession
import app.homejam.net.Playlist
import app.homejam.net.PlaylistDetail
import app.homejam.net.Radio
import app.homejam.net.ServerStream
import app.homejam.net.SourceAudio
import app.homejam.net.StreamEvent
import app.homejam.net.SyncEvent
import app.homejam.net.Track
import app.homejam.net.TrackPlaylist
import app.homejam.net.UserRef
import app.homejam.net.escaped
import app.homejam.net.get
import app.homejam.net.isTemporary
import app.homejam.net.request
import app.homejam.offline.ChangeOutbox
import app.homejam.offline.OfflineLibrary
import app.homejam.party.PartyMessage
import app.homejam.party.PartyPlayer
import app.homejam.party.PartySync
import app.homejam.party.ServerClock
import app.homejam.player.LocalSession
import app.homejam.player.PlayOutbox
import app.homejam.player.PlayerEngine
import app.homejam.player.PlayerModel
import app.homejam.player.PlayerNotice
import app.homejam.player.PlayerRole
import app.homejam.player.PlayerSync
import app.homejam.player.SoundSettings
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** A short message at the edge of the screen. */
class Toast(val text: String, val action: ToastAction? = null)

class ToastAction(@StringRes val label: Int, val run: () -> Unit)

/** Everything that belongs to the logged-in user: player, live data, downloads. Main thread only. */
class Account(private val app: App, me: Me) {
    val scope: CoroutineScope = MainScope()
    var me by mutableStateOf(me)
        private set
    val settings: Settings = app.settings
    val api = app.api
    val downloads = app.downloads
    val answers = app.answers
    val live = LiveData(scope)
    val player = PlayerModel()
    val connectivity = Connectivity(scope, settings.offlineMode) { api.isReachable() }
    var toast by mutableStateOf<Toast?>(null)

    /** The switch is on its way: saying goodbye to the server takes a moment. */
    var goesOffline by mutableStateOf(false)
        private set

    /** Newer than what the loaded lists say. */
    private val likes = mutableStateMapOf<Long, Boolean>()
    private val disk = Dispatchers.IO.limitedParallelism(1)
    private val sessionFile = File(app.sessions, "${me.id}.json")
    private val plays = PlayOutbox(File(app.filesDir, "plays.json"), { this.me.id }, { path, body -> api.send("POST", path, body) })
    private val clock: () -> Long = SystemClock::elapsedRealtime

    /** Likes and changes of playlists. In a folder that another server does not get. */
    val changes = ChangeOutbox(
        File(app.sessions, "changes-${me.id}.json"), UserRef(me.id, me.username), api, { connectivity.online }, ::sendChanges, ::changesSent,
    )
    private var sendsChanges: Job? = null

    val sync = PlayerSync(
        model = player,
        transport = api,
        clientId = app.clientId,
        connectivity = connectivity,
        scope = scope,
        clock = clock,
        local = readSession(),
        isDownloaded = downloads::has,
        onNotice = ::showNotice,
        save = ::saveSession,
        deviceId = settings.deviceId,
    )
    val party = PartySync(player, sync, api, app.clientId, scope, clock, ::showPartyMessage)
    val partyPlayer = PartyPlayer(
        core = app.core,
        scope = scope,
        clock = ServerClock(scope, { SystemClock.elapsedRealtimeNanos() / 1e6 }) { api.get("/api/time") },
        now = clock,
        onLost = { attempt { party.setSpeaking(false) } },
        offsetMs = settings.partyOffsetMs,
        saveOffset = { settings.partyOffsetMs = it },
    )
    private val engine = PlayerEngine(
        core = app.core,
        sync = sync,
        party = party,
        partyPlayer = partyPlayer,
        connectivity = connectivity,
        settings = { SoundSettings(this.me.normalizeVolume, this.me.crossfadeS * 1000L) },
        isDownloaded = downloads::has,
        onMissingFile = downloads::lost,
        onCount = { play ->
            val source = player.source.takeIf { player.current?.id == play.trackId }
            scope.launch { plays.send(play, source) }
        },
        onRelease = ::letGo,
    )
    private val versions = KnownVersions()
    private val stream = ServerStream(scope, api, { api.events(streamPath()) }, clock, Handlers())
    var inFront = false
        private set
    private var sleeping: Job? = null
    private val farewell: Job?
    private val network = app.getSystemService(ConnectivityManager::class.java)
    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            scope.launch {
                stream.wake(newNetwork = true)
                if (!connectivity.online) connectivity.check()
            }
        }
    }

    init {
        player.volume = settings.volume
        downloads.open(me.id)
        app.core.events = engine
        player.onChange(::playerChanged)
        connectivity.onChange { online ->
            if (!online) return@onChange
            stream.wake()
            live.bump(LiveData.ALL)
            downloads.refresh()
            sendChanges()
            scope.launch { plays.sendWaiting() }
        }
        network.registerDefaultNetworkCallback(networkCallback)
        farewell = sayGoodbye()
        sync.start(streamed = true)
        sendChanges()
        scope.launch { plays.sendWaiting() }
    }

    fun close() {
        network.unregisterNetworkCallback(networkCallback)
        stream.stop()
        party.stop()
        partyPlayer.stop()
        sync.stop()
        connectivity.stop()
        scope.cancel()
    }

    // --- device --------------------------------------------------------------------------------------------

    private fun streamPath(): String {
        val type = if (app.resources.configuration.smallestScreenWidthDp >= TABLET_DP) "tablet" else "phone"
        return "/api/events?client_id=${app.clientId}&device_id=${settings.deviceId}&name=${escaped(settings.deviceName)}" +
            "&type=$type&volume=${player.volume}&party=true"
    }

    /** The server hears of it when the stream opens. */
    fun rename(name: String) {
        settings.rename(name)
        if (!stream.running) return
        stream.stop()
        stream.start()
    }

    /** When the app was closed by force, the server still waits for that process and would send it what is tapped here. */
    private fun sayGoodbye(): Job? {
        val last = settings.lastClientId
        settings.lastClientId = app.clientId
        if (last == null || last == app.clientId) return null
        return scope.launch {
            try {
                api.send("POST", "/api/player/leave", buildJsonObject { put("client_id", last) })
            } catch (_: IOException) {
                // The server notices by itself.
            }
        }
    }

    // --- in front and in the background --------------------------------------------------------------------

    /** Whether the sound comes from this device, alone or together with others. */
    val makesSound: Boolean
        get() = player.role == PlayerRole.LOCAL || (player.role == PlayerRole.PARTY && party.speaking)

    private val playsHere: Boolean get() = makesSound && player.isPlaying

    fun appeared() {
        inFront = true
        if (stream.running) {
            stayAwake()
            stream.wake()
        } else {
            wakeUp()
        }
        downloads.refresh()
        scope.launch { loadMe() }
        app.update.appeared()
    }

    fun disappeared() {
        inFront = false
        sync.saveLocal()
        sleepSoon()
    }

    private fun stayAwake() {
        sleeping?.cancel()
        sleeping = null
    }

    private fun wakeUp() {
        val goodnight = sleeping
        stayAwake()
        scope.launch {
            farewell?.join()
            // Arriving after the new stream, it would put this app to sleep again.
            goodnight?.join()
            startStream()
        }
    }

    private fun startStream() {
        if ((inFront || playsHere) && !connectivity.offlineMode) stream.start()
    }

    /** Nobody looks and nothing plays: the connection would only empty the battery. The other devices should know. */
    private fun sleepSoon() {
        if (inFront || playsHere || sleeping != null) return
        // Paused music stays in the notification for a while, and other devices can start it again.
        val paused = makesSound && player.current != null && app.core.entries.isNotEmpty()
        sleeping = scope.launch {
            delay(if (paused) RELEASE_MS else SLEEP_MS)
            // The server keeps a sleeping phone in the list of devices for ten minutes. A paused one had them already.
            if (!inFront && !playsHere) sleep(staysListed = !paused)
            sleeping = null
        }
    }

    private suspend fun sleep(staysListed: Boolean) {
        stream.stop()
        letGo()
        withTimeoutOrNull(FAREWELL_MS) { sync.leave(sleeping = staysListed) }
    }

    /** The user swiped the app away while the music was paused. */
    fun dismissed() {
        stayAwake()
        scope.launch { sleep(staysListed = false) }
    }

    /** Nothing to play any more: no notification, no service. */
    private fun letGo() {
        app.core.clear()
        app.service.release()
    }

    private fun playerChanged() {
        engine.update()
        if (player.volume != settings.volume) settings.volume = player.volume
        if (inFront) return
        if (!playsHere) {
            sleepSoon()
        } else {
            // Started from the notification or with the headphones.
            if (stream.running) stayAwake() else wakeUp()
        }
    }

    private fun readSession(): LocalSession? = try {
        if (sessionFile.exists()) ApiJson.decodeFromString<LocalSession>(sessionFile.readText()) else null
    } catch (_: IllegalArgumentException) {
        null
    } catch (_: IOException) {
        null
    }

    /** Not in [scope]: the last one is written when the account closes. */
    private fun saveSession(session: LocalSession) {
        app.scope.launch(disk) {
            try {
                app.sessions.mkdirs()
                val part = File(sessionFile.path + ".part")
                part.writeText(ApiJson.encodeToString(session))
                part.renameTo(sessionFile)
            } catch (_: IOException) {
                // The device is full.
            }
        }
    }

    // --- offline mode --------------------------------------------------------------------------------------

    /** The switch belongs to this device: it uses no network and plays its downloads. */
    fun setOfflineMode(on: Boolean) {
        if (on == connectivity.offlineMode || goesOffline) return
        if (!on) {
            settings.offlineMode = false
            connectivity.switchOfflineMode(false)
            downloads.resume()
            startStream()
            return
        }
        goesOffline = true
        scope.launch {
            // Without an answer the switch must not hang.
            if (connectivity.online) withTimeoutOrNull(FAREWELL_MS) { partyAndSessionGoodbye() }
            settings.offlineMode = true
            api.cancelAll()
            stream.stop()
            party.stop()
            connectivity.switchOfflineMode(true)
            downloads.pause()
            app.core.connectionForbidden()
            goesOffline = false
        }
    }

    private suspend fun partyAndSessionGoodbye() {
        try {
            if (party.party != null) party.leave()
        } catch (_: IOException) {
            // The party notices by itself.
        }
        sync.part()
    }

    /** What this device can answer to a request that does not reach the server. */
    suspend fun offlineAnswer(path: String): String? {
        val plan = downloads.plan ?: return null
        TRACK_PLAYLISTS.matchEntire(path)?.let { return playlistsWith(it.groupValues[1].toLong()) }
        return OfflineLibrary(plan, downloads.stored.keys).answer(path, answers.read(path))
    }

    /** The playlists that have a song, as far as this device knows what they contain. */
    private suspend fun playlistsWith(track: Long): String? {
        val lists = ApiJson.decodeFromString<List<Playlist>>(offlineAnswer(LIBRARY_LISTS) ?: return null)
        val found = lists.mapNotNull { list ->
            val entries = offlineAnswer("/api/playlists/${list.id}")?.let { ApiJson.decodeFromString<PlaylistDetail>(it).entries }
            entries?.find { it.track.id == track }?.let { TrackPlaylist(list.id, it.canRemove) }
        }
        return ApiJson.encodeToString(found)
    }

    // --- changes without a connection ----------------------------------------------------------------------

    /** Until everything has arrived, or there is no connection. */
    private fun sendChanges() {
        if (sendsChanges?.isActive == true) return
        sendsChanges = scope.launch {
            while (changes.waiting.isNotEmpty() && connectivity.online) {
                changes.sendWaiting()
                if (changes.waiting.isEmpty()) break
                connectivity.check()
                delay(MAX_PAUSE_MS)
            }
        }
    }

    private fun changesSent(refused: Int) {
        if (refused > 0) toast = Toast(app.resources.getQuantityString(R.plurals.changes_refused, refused, refused))
        live.bump(LiveData.ALL)
        // Now the server knows what the downloaded lists contain.
        downloads.refresh()
    }

    // --- events --------------------------------------------------------------------------------------------

    @Serializable
    private data class Volume(val volume: Float? = null, val seq: Long? = null)

    @Serializable
    private data class Transfer(val transferId: String)

    @Serializable
    private data class TrackStatus(
        val id: Long = 0,
        val status: String = "",
        val youtubeId: String? = null,
        val sourceAudio: SourceAudio? = null,
        /** Null is no cover; an older server says nothing about it. */
        val coverId: String? = UNKNOWN,
        val coverColor: CoverColor? = null,
    )

    private inner class Handlers : ServerStream.Handlers {
        override fun onEvent(event: StreamEvent) = receive(event)

        override fun isCurrent(answer: AliveAnswer) =
            versions.isCurrent(answer) && sync.isCurrent(answer) && party.isCurrent(answer)

        override fun onLoggedOut() = app.refused()

        override fun onTrouble() {
            scope.launch { connectivity.check() }
        }
    }

    private fun receive(event: StreamEvent) {
        if (event.id.isNotEmpty()) versions.see(event.id)
        when (event.type) {
            "sync" -> {
                val state = ServerStream.read<SyncEvent>(event) ?: return
                val topics = versions.sync(state.epoch, state.versions) ?: LiveData.ALL
                if ("likes" in topics) likes.clear()
                live.bump(topics + "devices")
                // First the party: in one the own session waits.
                state.party?.let(party::receive)
                sync.receive(state.player)
            }
            "player" -> ServerStream.read<PlayerSession>(event)?.let(sync::receive)
            "party" -> ServerStream.read<PartyView>(event)?.let(party::receive)
            "player_volume" -> ServerStream.read<Volume>(event)?.let { sync.receiveVolume(it.volume, it.seq) }
            "transfer_request" -> ServerStream.read<Transfer>(event)?.let {
                scope.launch { sync.acceptTransfer(it.transferId) }
            }
            "changed" -> {
                val change = ServerStream.read<ChangedEvent>(event) ?: return
                when (change.topic) {
                    "likes" -> {
                        if (change.trackId != null && change.liked != null) {
                            setLiked(change.trackId, change.liked)
                            if (change.liked) setKept(change.trackId)
                        }
                        downloads.refresh()
                    }
                    "me" -> scope.launch { loadMe() }
                    "playlists" -> downloads.refresh()
                    "library" -> downloads.refreshSoon()
                }
                live.bump(change.topic)
            }
            "track" -> {
                val track = ServerStream.read<TrackStatus>(event)
                if (track?.status in setOf("ready", "deleted")) downloads.refreshSoon()
                if (track?.status == "ready" && track.coverId != UNKNOWN) {
                    val before = player.queue
                    player.updateTrack(track.id) {
                        it.copy(
                            coverId = track.coverId, hasCover = track.coverId != null, coverColor = track.coverColor,
                            youtubeId = track.youtubeId ?: it.youtubeId,
                            sourceAudio = if (track.youtubeId != null) track.sourceAudio else it.sourceAudio,
                        )
                    }
                    if (before !== player.queue && player.role == PlayerRole.LOCAL && app.core.entries.isNotEmpty()) {
                        engine.update()
                    }
                }
                live.bump("library")
            }
            "job", "job_item" -> live.bump("jobs")
        }
    }

    // --- user ----------------------------------------------------------------------------------------------

    private suspend fun loadMe() {
        try {
            take(api.get("/api/auth/me"))
        } catch (_: IOException) {
            // What is known goes on.
        }
    }

    private fun take(me: Me) {
        // The default was changed in the web app: it counts again.
        if (me.importPrivate != this.me.importPrivate) importsPrivate = null
        this.me = me
        settings.update(me)
        engine.update()
    }

    /** Shows [me] at once and sends [changes]. */
    fun change(me: Me, changes: JsonObjectBuilder.() -> Unit) {
        val before = this.me
        this.me = me
        engine.update()
        attempt(undo = { this.me = before }) { take(api.request("PATCH", "/api/me", buildJsonObject(changes))) }
    }

    // --- likes and the queue -------------------------------------------------------------------------------

    fun isLiked(track: Track): Boolean = likes[track.id] ?: track.liked

    private fun setLiked(id: Long, liked: Boolean) {
        likes[id] = liked
        player.updateTrack(id) { it.copy(liked = liked) }
    }

    fun toggleLike(track: Track) {
        val liked = !isLiked(track)
        setLiked(track.id, liked)
        attempt(undo = { setLiked(track.id, !liked) }) {
            changes.like(track, liked)
            if (liked) {
                setKept(track.id)
                sync.acceptSuggestion(track.id, PlayerContext("liked"))
            }
            // The server does not tell of what it does not know yet.
            if (changes.waiting.isNotEmpty()) live.bump("likes")
        }
    }

    /** Takes a song of the smart shuffle into the playlist that plays. */
    fun addSuggestion(track: Track, list: Playlist) {
        attempt {
            changes.add(list.id, track)
            sync.acceptSuggestion(track.id, PlayerContext("playlist", list.id))
            live.bump("playlists")
            say(R.string.suggestion_added, track.title, list.name)
        }
    }

    /** The queue is out of sight, so a message says that it worked. A party answers itself. */
    fun addToQueue(tracks: List<Track>) {
        sync.addToQueue(tracks)
        if (player.role != PlayerRole.PARTY) say(R.string.queue_added, tracks.first().title)
    }

    fun playNext(track: Track) {
        sync.playNext(listOf(track))
        if (player.role != PlayerRole.PARTY) say(R.string.queue_next, track.title)
    }

    // --- radio ---------------------------------------------------------------------------------------------

    /** The song of a new radio that the server does not know yet. */
    var startsRadio by mutableStateOf<Long?>(null)
        private set

    /** Newer than what the loaded lists say, like [likes]. */
    private var kept by mutableStateOf(emptySet<Long>())

    /** A radio loaded the song: it is in no list and disappears unless the user keeps it. A like keeps it as well. */
    fun isBorrowed(track: Track): Boolean = track.temporary && track.id !in kept && !isLiked(track)

    /**
     * The title of a private file would have to go to YouTube, and a party plays no private songs, which the ones of a radio
     * are.
     */
    fun canStartRadio(track: Track): Boolean =
        connectivity.online && player.role != PlayerRole.PARTY && track.isReady && !(track.uploaded && track.private)

    /** Plays the song at once; the server adds the songs that follow. */
    fun startRadio(track: Track) {
        sync.startRadio(track)
        startsRadio = track.id
        attempt {
            try {
                val radio = api.send("POST", Radio.START, buildJsonObject { put("track_id", track.id) })
                answers.values.remove(Radio.path(track.id))
                answers.write(Radio.path(track.id), radio)
            } finally {
                if (startsRadio == track.id) startsRadio = null
            }
            live.bump("radio")
        }
    }

    /** Takes a radio out of the playlists or puts it back there; whether it plays does not matter. */
    fun hideRadio(seedTrackId: Long, hidden: Boolean, undo: () -> Unit = {}): Job = attempt(undo) {
        api.send("PATCH", Radio.path(seedTrackId), buildJsonObject { put("hidden", hidden) })
        if (hidden) say(R.string.radio_hidden)
        live.bump("radio")
    }

    private fun setKept(id: Long) {
        kept = kept + id
        player.updateTrack(id) { it.copy(temporary = false) }
    }

    fun keep(track: Track) {
        kept = kept + track.id
        attempt(undo = { kept = kept - track.id }) {
            api.send("POST", "/api/tracks/${track.id}/keep")
            setKept(track.id)
            say(R.string.radio_kept, track.title)
            live.bump(listOf("radio", "library"))
        }
    }

    /** As many songs again as a radio begins with; the server tells when they are there. */
    fun extendRadio(radio: Radio): Job = attempt {
        api.send("POST", "${radio.path}/extend")
        live.bump("radio")
    }

    /** Other songs take the place of those that wait; the server tells when they are there. */
    fun setRadioMood(radio: Radio, mood: String, undo: () -> Unit): Job = attempt(undo) {
        api.send("PATCH", radio.path, buildJsonObject { put("mood", mood) })
        live.bump("radio")
    }

    /** All songs of a radio; the server downloads those that are not there yet. */
    fun keepRadio(radio: Radio): Job = attempt {
        val after: Radio = api.request("POST", "${radio.path}/keep")
        setKept(after)
        val loading = after.entries.count { it.state == "loading" }
        if (loading > 0) say(R.string.radio_kept_all_loading, loading) else say(R.string.radio_kept_all)
        live.bump(listOf("radio", "library"))
    }

    /** A new playlist with all songs of a radio, which keeps them. */
    suspend fun makePlaylist(radio: Radio, name: String): Playlist {
        val made: Playlist = api.request("POST", "${radio.path}/playlist", buildJsonObject { put("name", name) })
        setKept(radio)
        live.bump(listOf("radio", "library", "playlists"))
        return made
    }

    private fun setKept(radio: Radio) {
        setKept(radio.seedTrackId)
        radio.entries.forEach { entry -> entry.track?.let { setKept(it.id) } }
    }

    // --- requests ------------------------------------------------------------------------------------------

    fun say(@StringRes text: Int, vararg values: Any) {
        toast = Toast(app.getString(text, *values))
    }

    fun fail(error: IOException) {
        toast = Toast(app.errorText(error))
    }

    /** Runs a change. When the server refuses it, [undo] takes it back and the user reads why. */
    fun attempt(undo: () -> Unit = {}, run: suspend () -> Unit): Job = scope.launch {
        try {
            run()
        } catch (e: IOException) {
            undo()
            fail(e)
        }
    }

    /** For parts of a page: tries again until it is there, or null when the server refuses it. */
    suspend inline fun <reified T> fetch(path: String): T? {
        var pause = FIRST_PAUSE_MS
        while (true) {
            if (!connectivity.online) offlineAnswer(path)?.let { return ApiJson.decodeFromString<T>(changes.complete(path, it)!!) }
            // Whoever waits asks again when the connection is back.
            if (connectivity.offlineMode) return null
            try {
                return ApiJson.decodeFromString<T>(changes.complete(path, api.send("GET", path))!!)
            } catch (e: IOException) {
                if (!e.isTemporary) return null
            }
            delay(pause)
            pause = minOf(pause * 2, MAX_PAUSE_MS)
        }
    }

    /** The switch next to what can be imported; it begins as the user set it in the web app. */
    var importsPrivate by mutableStateOf<Boolean?>(null)

    /** [mode] is `video` or `playlist`. */
    fun importLink(url: String, mode: String, title: String, undo: () -> Unit = {}) = import("/api/import", title, undo) {
        put("url", url)
        put("mode", mode)
    }

    fun import(path: String, title: String, undo: () -> Unit, body: JsonObjectBuilder.() -> Unit = {}): Job {
        return attempt(undo) {
            api.send("POST", path, buildJsonObject {
                body()
                put("private", importsPrivate ?: me.importPrivate)
            })
            say(R.string.import_started, title)
            live.bump("jobs")
        }
    }

    // --- messages ------------------------------------------------------------------------------------------

    private fun showNotice(notice: PlayerNotice) {
        val name = notice.name ?: app.getString(R.string.notice_device)
        toast = Toast(
            when (notice.code) {
                "target_lost" -> app.getString(R.string.notice_target_lost, name)
                "taken_over" -> app.getString(R.string.notice_taken_over, name)
                "play_blocked" -> app.getString(R.string.notice_play_blocked)
                "tracks_failed" -> app.getString(R.string.notice_tracks_failed)
                "not_downloaded" -> app.getString(R.string.notice_not_downloaded)
                "transfer_failed" -> app.getString(R.string.notice_transfer_failed, name)
                else -> app.getString(R.string.error_unknown)
            },
        )
    }

    private fun showPartyMessage(message: PartyMessage) = when (message) {
        is PartyMessage.Added -> say(R.string.party_added, message.title)
        is PartyMessage.AddedMany ->
            toast = Toast(app.resources.getQuantityString(R.plurals.party_added_many, message.count, message.count))
        PartyMessage.NotAdded -> say(R.string.party_not_added)
        PartyMessage.Ended -> say(R.string.party_ended)
        is PartyMessage.Failed -> fail(message.error)
    }

    companion object {
        const val FIRST_PAUSE_MS = 2000L
        private const val UNKNOWN = "?"
        const val MAX_PAUSE_MS = 30_000L
        private const val LIBRARY_LISTS = "/api/playlists?scope=library"
        private val TRACK_PLAYLISTS = Regex("/api/tracks/(\\d+)/playlists")
        private const val TABLET_DP = 600
        private const val SLEEP_MS = 8000L
        private const val RELEASE_MS = 600_000L
        private const val FAREWELL_MS = 2000L
    }
}
