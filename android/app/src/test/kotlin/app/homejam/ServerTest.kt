package app.homejam

import app.homejam.net.AlbumDetail
import app.homejam.net.Api
import app.homejam.net.ApiException
import app.homejam.net.Artist
import app.homejam.net.ArtistDetail
import app.homejam.net.Connectivity
import app.homejam.net.Device
import app.homejam.net.HomeData
import app.homejam.net.Job
import app.homejam.net.JobDetail
import app.homejam.net.Login
import app.homejam.net.Me
import app.homejam.net.OfflineModeException
import app.homejam.net.Page
import app.homejam.net.PartyView
import app.homejam.net.PlayerContext
import app.homejam.net.PlayerSession
import app.homejam.net.Playlist
import app.homejam.net.PlaylistDetail
import app.homejam.net.Radio
import app.homejam.net.RadioRef
import app.homejam.net.Repeat
import app.homejam.net.SearchResult
import app.homejam.net.ServerStream
import app.homejam.net.SimilarTracks
import app.homejam.net.SoundSearchResult
import app.homejam.net.StreamEvent
import app.homejam.net.SyncEvent
import app.homejam.net.Track
import app.homejam.net.Transport
import app.homejam.net.UserRef
import app.homejam.net.YtMusicAlbum
import app.homejam.net.YtMusicArtist
import app.homejam.net.YtMusicSearchResult
import app.homejam.net.get
import app.homejam.net.request
import app.homejam.party.PartyMessage
import app.homejam.party.PartySync
import app.homejam.player.LocalSession
import app.homejam.player.PlayerModel
import app.homejam.player.PlayerNotice
import app.homejam.player.PlayerRole
import app.homejam.player.PlayerSync
import app.homejam.player.ShuffleMode
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job as Task
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

private val SERVER: String? = System.getenv("SERVER")

/**
 * Two apps without a window against a real server. Only with `SERVER=http://localhost:8000` in the environment and the demo
 * server of `ios/ci/demo_server.py` there (see android/README.md).
 */
class ServerTest {
    @Before
    fun needsAServer() = assumeTrue(SERVER != null)

    /** A device without sound: it says itself when a track is over. */
    private class Phone(
        scope: CoroutineScope, token: String, local: LocalSession? = null, deviceId: String? = null, name: String = "Test",
    ) : ServerStream.Handlers {
        val id = UUID.randomUUID().toString().replace("-", "")
        private val device = deviceId ?: id
        val api = Api({ SERVER }, { token }, id)
        private val task = Task(scope.coroutineContext[Task])
        private val scope = CoroutineScope(scope.coroutineContext + task)

        /** No connection. */
        var cut = false
        val transport = object : Transport {
            override suspend fun send(method: String, path: String, body: JsonObject?): String {
                if (cut) throw OfflineModeException()
                return api.send(method, path, body)
            }
        }
        val model = PlayerModel()
        val connectivity = Connectivity(this.scope) { !cut && api.isReachable() }
        var saved: LocalSession? = null
        val messages = mutableListOf<PartyMessage>()
        val topics = mutableListOf<String>()
        val notices = mutableListOf<PlayerNotice>()
        val sync = PlayerSync(
            model, transport, id, connectivity, this.scope, ::now, local, onNotice = notices::add, save = { saved = it }, deviceId = device,
        )
        val party = PartySync(model, sync, transport, id, this.scope, ::now, messages::add)
        val stream = ServerStream(
            this.scope, transport, { api.events("/api/events?client_id=$id&device_id=$device&name=$name&type=phone&party=true") }, ::now, this,
        )

        private fun now() = System.nanoTime() / 1_000_000

        fun start() {
            sync.start(streamed = true)
            stream.start()
        }

        /** Also takes over from a device of an earlier test, which the server still waits for. */
        suspend fun startActive() {
            start()
            waitUntil("the first session") { saved != null }
            if (model.role == PlayerRole.REMOTE) sync.transferHere()
        }

        suspend fun stop() {
            stream.stop()
            party.stop()
            sync.stop()
            connectivity.stop()
            task.cancelAndJoin()
        }

        @Serializable
        private data class Transfer(val transferId: String)

        @Serializable
        private data class Topic(val topic: String)

        override fun onEvent(event: StreamEvent) {
            when (event.type) {
                "sync" -> ServerStream.read<SyncEvent>(event)!!.let {
                    it.party?.let(party::receive)
                    sync.receive(it.player)
                }
                "party" -> party.receive(ServerStream.read<PartyView>(event)!!)
                "player" -> sync.receive(ServerStream.read<PlayerSession>(event)!!)
                "changed" -> topics += ServerStream.read<Topic>(event)!!.topic
                "transfer_request" -> scope.launch { sync.acceptTransfer(ServerStream.read<Transfer>(event)!!.transferId) }
            }
        }

        override fun isCurrent(answer: app.homejam.net.AliveAnswer) = sync.isCurrent(answer) && party.isCurrent(answer)
        override fun onLoggedOut() = Unit
        override fun onTrouble() = Unit

        suspend fun waitUntil(what: String, tries: Int = 80, done: () -> Boolean) {
            repeat(tries) {
                if (done()) return
                delay(50)
            }
            assertTrue(what, done())
        }

        val queueIds get() = model.queue.map(Track::id)
    }

    /** Every test has a user of its own. */
    private suspend fun login(username: String): String =
        Api({ SERVER }, { null }, "x").request<Login>("POST", "/api/auth/app-login", buildJsonObject {
            put("username", username)
            put("password", "demodemo")
            put("device_name", "Test")
        }).token

    private suspend fun tracks(phone: Phone): List<Track> =
        phone.api.get<Page<Track>>("/api/tracks?limit=20&sort=title&status=ready").items

    @Test
    fun `every answer can be read`() = runBlocking {
        val token = login("demo")
        val api = Api({ SERVER }, { token }, "x")
        assertEquals("demo", api.get<Me>("/api/auth/me").username)
        assertFalse(api.get<HomeData>("/api/home").isEmpty)
        val lists = api.get<List<Playlist>>("/api/playlists?scope=library")
        assertFalse(api.get<PlaylistDetail>("/api/playlists/${lists[0].id}").tracks.isEmpty())
        val artist = api.get<ArtistDetail>("/api/artists/${api.get<List<Artist>>("/api/artists")[0].id}")
        assertFalse(api.get<AlbumDetail>("/api/albums/${artist.albums[0].id}").tracks.isEmpty())
        val found = api.get<SearchResult>("/api/search?q=ember")
        assertFalse(found.tracks.isEmpty())
        api.get<SoundSearchResult>("/api/search/sound?q=rain")
        api.get<SimilarTracks>("/api/tracks/${found.tracks[0].id}/similar")
        val music = api.get<YtMusicSearchResult>("/api/ytmusic/search?q=tide")
        api.get<YtMusicAlbum>("/api/ytmusic/albums/${music.albums[0].browseId}")
        assertEquals(3, api.get<YtMusicArtist>("/api/ytmusic/artists/${music.artists[0].channelId}").releases.size)
        api.get<List<Device>>("/api/devices")
        api.get<List<Track>>("/api/likes")
        val job = api.request<JobDetail>("POST", "/api/import", buildJsonObject {
            put("url", "https://music.youtube.com/watch?v=${music.songs[0].youtubeId}")
            put("mode", "video")
        })
        assertTrue(api.get<List<Job>>("/api/import/jobs").any { it.id == job.id })
        val missing = runCatching { api.get<Track>("/api/tracks/99999") }.exceptionOrNull() as ApiException
        assertEquals("track_not_found", missing.code)
    }

    @Test
    fun `the smart shuffle adds songs until it is switched off`() = runBlocking {
        val token = login("smart")
        val one = Phone(this, token)
        val two = Phone(this, token)
        one.startActive()
        two.start()
        val songs = tracks(one).take(8)
        val liked = PlayerContext("liked")
        one.sync.setShuffle(ShuffleMode.SMART)
        one.sync.playContext(songs, 2, liked)
        // Runs on whatever order the server has made of it.
        one.sync.next()
        one.waitUntil("suggestions") { one.model.suggested.size == 2 }
        two.waitUntil("the same on the second app") { two.queueIds == one.queueIds && two.model.suggested == one.model.suggested }
        assertEquals(ShuffleMode.SMART, two.model.shuffleMode(liked))
        assertEquals(1, one.model.index)
        assertTrue(one.model.suggested.none { id -> songs.any { it.id == id } })

        val kept = two.model.suggested.first()
        two.sync.acceptSuggestion(kept, liked)
        one.waitUntil("one of them is kept") { one.model.suggested.size == 1 && kept !in one.model.suggested }
        two.sync.setShuffle(ShuffleMode.OFF)
        one.waitUntil("the other one is gone") { !one.model.shuffle && one.queueIds == songs.map(Track::id) + kept }
        assertEquals(one.queueIds, two.queueIds)
        two.stop()
        one.stop()
    }

    @Test
    fun `one app plays, the other controls it`() = runBlocking {
        val token = login("control")
        val one = Phone(this, token)
        val two = Phone(this, token)
        one.startActive()
        two.start()
        val songs = tracks(one)
        one.sync.playContext(songs, 2, PlayerContext("tracks"))
        assertTrue("starts at once", one.model.isPlaying && one.model.current?.id == songs[2].id)
        two.waitUntil("the second app shows the music of the first") {
            two.model.role == PlayerRole.REMOTE && two.model.current?.id == songs[2].id && two.model.isPlaying
        }
        assertTrue(one.model.role == PlayerRole.LOCAL && one.sync.active)
        two.sync.next()
        one.waitUntil("next on the second app") { one.model.current?.id == songs[3].id }
        two.sync.setShuffle(ShuffleMode.ON)
        one.waitUntil("shuffle") { one.model.shuffle && one.queueIds == two.queueIds }
        assertTrue(one.queueIds != songs.map(Track::id))
        two.sync.setShuffle(ShuffleMode.OFF)
        one.waitUntil("shuffle off") { !one.model.shuffle }
        assertEquals(songs.map(Track::id), one.queueIds)
        val seeks = one.model.seeks
        two.sync.seek(20_000)
        // The server adds the time that went by until its answer.
        one.waitUntil("seek") { one.model.positionMs in 20_000..25_000 && one.model.seeks > seeks }

        two.sync.transferHere()
        one.waitUntil("the music moved") { one.model.role == PlayerRole.REMOTE }
        two.waitUntil("here now") { two.model.role == PlayerRole.LOCAL && two.model.isPlaying && two.sync.active }
        two.sync.transfer("client", one.id)
        two.waitUntil("and back, after the first app agreed") { two.model.role == PlayerRole.REMOTE }
        assertTrue(one.model.role == PlayerRole.LOCAL && one.model.isPlaying)

        // Both at once: nothing may get lost or stuck.
        one.sync.addToQueue(listOf(songs[0]))
        two.sync.addToQueue(listOf(songs[1]))
        two.sync.setRepeat(Repeat.ALL)
        one.waitUntil("both additions") { one.model.queue.size == songs.size + 2 && one.model.repeat == Repeat.ALL }
        two.waitUntil("same queue") { two.queueIds == one.queueIds && two.model.queued == one.model.queued }
        assertEquals(2, one.model.queued.size)
        one.sync.pause()
        two.waitUntil("paused") { !two.model.isPlaying }
        one.sync.clearUpcoming()
        one.sync.setRepeat(Repeat.OFF)
        two.waitUntil("cleared") { two.model.queue.size == two.model.index + 1 && two.model.repeat == Repeat.OFF }
        one.stop()
        two.stop()
    }

    /** The same steps as `Account.startRadio`. */
    @Test
    fun `a radio goes on with songs of the server`() = runBlocking {
        val phone = Phone(this, login("radio"))
        phone.startActive()
        assertEquals(emptyList<RadioRef>(), phone.api.get<List<RadioRef>>(RadioRef.PATH))
        val songs = tracks(phone)
        phone.sync.playContext(songs, 1, PlayerContext("tracks"))
        phone.sync.addToQueue(listOf(songs[5]))
        phone.waitUntil("plays") { phone.sync.active }
        phone.sync.setPosition(9000, 40_000)
        phone.sync.startRadio(songs[1])
        assertEquals("the queued song stays, the rest of the list goes", listOf(songs[1].id, songs[5].id), phone.queueIds)
        assertTrue("the song goes on", phone.model.positionMs == 9000L && phone.model.isPlaying)
        val body = buildJsonObject { put("track_id", songs[1].id) }
        assertEquals(songs[1].id, phone.api.request<Radio>("POST", Radio.START, body).seedTrackId)

        // The server looks every two seconds, and a download of the demo takes one.
        phone.waitUntil("the first song of the radio", tries = 400) { phone.model.queue.size > 2 }
        val song = phone.model.queue[2]
        assertTrue(song.temporary && song.private && song.isReady && phone.model.isPlaying)
        assertEquals(PlayerContext(PlayerContext.RADIO, songs[1].id), phone.model.context)
        val radio = phone.api.get<Radio>(Radio.path(songs[1].id))
        assertTrue(!radio.starting && radio.notice == null)
        assertTrue(radio.entries.first { it.track?.id == song.id }.new)
        assertTrue("some are only announced", radio.entries.any { it.track == null })

        assertFalse(phone.api.request<Track>("POST", "/api/tracks/${song.id}/keep").temporary)
        phone.waitUntil("the page hears of it") { "radio" in phone.topics }

        // It stands among the playlists until it is hidden.
        assertEquals(songs[1].id, radio.seed?.id)
        assertEquals(listOf(songs[1].id), phone.api.get<List<RadioRef>>(RadioRef.PATH).map { it.seed.id })
        val hide = buildJsonObject { put("hidden", true) }
        assertTrue(phone.api.request<Radio>("PATCH", radio.path, hide).hidden)
        assertEquals(emptyList<RadioRef>(), phone.api.get<List<RadioRef>>(RadioRef.PATH))

        // More songs, and then all of them.
        assertTrue(phone.api.request<Radio>("POST", "${radio.path}/extend").extending)
        var longer = radio
        repeat(50) {
            if (longer.entries.size > radio.entries.size && !longer.extending) return@repeat
            delay(200)
            longer = phone.api.get(radio.path)
        }
        assertEquals("a whole round", radio.entries.size + 25, longer.entries.size)
        assertTrue("the ones before stay", radio.entries.all { old -> longer.entries.any { it.youtubeId == old.youtubeId } })
        assertTrue(longer.unkept!! > 0)
        val made: Playlist = phone.api.request("POST", "${radio.path}/playlist", buildJsonObject { put("name", "Evening") })
        assertEquals("the first song as well", longer.entries.size + 1, made.trackCount)
        assertEquals(0, phone.api.request<Radio>("POST", "${radio.path}/keep").unkept)
        phone.api.send("DELETE", "/api/playlists/${made.id}")
        phone.api.send("DELETE", "/api/radio/feedback")
        phone.sync.pause()
        phone.waitUntil("paused") { !phone.model.isPlaying }
        phone.stop()
    }

    @Test
    fun `a tap before the session is known counts`() = runBlocking {
        val token = login("tap")
        var songs = emptyList<Track>()
        repeat(12) { round ->
            val phone = Phone(this, token)
            val other = Phone(this, token)
            if (songs.isEmpty()) songs = tracks(phone)
            phone.start()
            other.start()
            // Before the stream answers, while the queue is loading, and after it.
            delay(round * 4L)
            phone.sync.playContext(songs, round, PlayerContext("tracks"))
            other.waitUntil("round $round") {
                other.model.current?.id == songs[round].id && other.model.isPlaying && other.model.role == PlayerRole.REMOTE
            }
            assertTrue(phone.sync.active && phone.model.isPlaying && phone.model.index == round)
            phone.sync.pause()
            other.waitUntil("paused") { !other.model.isPlaying }
            phone.sync.leave()
            phone.stop()
            other.stop()
        }
    }

    @Test
    fun `an app that sleeps stays in the list of devices, a closed one does not`() = runBlocking {
        val token = login("sleep")
        val phone = Phone(this, token)
        val other = Phone(this, token)
        phone.startActive()
        other.start()
        suspend fun listed() = other.api.get<List<Device>>("/api/devices").any { it.id == phone.id && it.online }
        assertTrue(listed())
        phone.sync.leave(sleeping = true)
        assertTrue(listed())
        phone.sync.leave()
        assertTrue(!listed())
        phone.stop()
        other.stop()
    }

    /** The pause did not get through before the system stopped the app, so for the server the phone was lost while it played. */
    @Test
    fun `an app is not told that it was lost itself`() = runBlocking {
        val token = login("lost")
        val phone = Phone(this, token, name = "Sleeper")
        val other = Phone(this, token)
        phone.startActive()
        other.start()
        phone.sync.playContext(tracks(phone), 0, PlayerContext("tracks"))
        other.waitUntil("it plays") { other.model.role == PlayerRole.REMOTE && other.model.isPlaying }
        phone.cut = true
        phone.stream.stop()
        phone.sync.pause()
        phone.sync.leave(sleeping = true)
        phone.api.send("POST", "/api/player/leave", buildJsonObject { put("client_id", phone.id) })
        other.waitUntil("the others hear of it") { other.notices.any { it.code == "target_lost" } }
        phone.cut = false
        phone.stream.start()
        phone.waitUntil("awake") { phone.connectivity.online }
        delay(500)
        assertEquals(emptyList<PlayerNotice>(), phone.notices)
        phone.stop()
        other.stop()
    }

    /** The system ended the app while it played, and the user opens it again before the server gave the old process up. */
    @Test
    fun `a new start is not told that the old one was lost`() = runBlocking {
        val token = login("restart")
        val old = Phone(this, token, deviceId = "restarted", name = "Phone")
        val other = Phone(this, token)
        old.startActive()
        other.start()
        old.sync.playContext(tracks(old), 0, PlayerContext("tracks"))
        other.waitUntil("it plays") { other.model.role == PlayerRole.REMOTE && other.model.isPlaying }
        old.stop()
        val new = Phone(this, token, deviceId = "restarted", name = "Phone")
        new.start()
        new.waitUntil("the old one still counts") { new.model.role == PlayerRole.REMOTE && new.model.current != null }
        new.api.send("POST", "/api/player/leave", buildJsonObject { put("client_id", old.id) })
        other.waitUntil("the others hear of it") { other.notices.any { it.code == "target_lost" } }
        new.waitUntil("nobody is active") { new.model.role == PlayerRole.LOCAL && !new.model.isPlaying }
        assertEquals(emptyList<PlayerNotice>(), new.notices)
        new.stop()
        other.stop()
    }

    @Test
    fun `plays on without a connection`() = runBlocking {
        val phone = Phone(this, login("offline"))
        phone.startActive()
        val songs = tracks(phone)
        phone.sync.playContext(songs, 0, PlayerContext("tracks"))
        phone.waitUntil("active") { phone.sync.active }
        phone.cut = true
        phone.connectivity.check()
        phone.sync.ended()
        phone.sync.ended()
        assertTrue(phone.model.index == 2 && phone.model.isPlaying)
        phone.waitUntil("remembered") { phone.saved?.changedOffline == true && phone.saved?.index == 2 }
        phone.cut = false
        phone.connectivity.check()
        phone.waitUntil("the server knows it") { phone.sync.active && phone.saved?.changedOffline == false }
        val session = phone.api.get<PlayerSession>("/api/player")
        assertTrue(session.index == 2 && session.isPlaying && session.trackId == songs[2].id)
        phone.sync.pause()
        phone.stop()
    }

    @Test
    fun `starts without a connection`() = runBlocking {
        val local = LocalSession(queue = (1L..3).map(::track), index = 1, positionMs = 5000, revision = -5)
        val phone = Phone(this, "ba_x", local)
        phone.cut = true
        phone.sync.start(streamed = false)
        phone.waitUntil("the last queue") { phone.model.current?.id == 2L }
        assertTrue(!phone.model.isPlaying && phone.model.positionMs == 5000L)
        phone.sync.play()
        assertTrue(phone.model.isPlaying)
        phone.stop()
    }

    @Test
    fun `the offline mode brings back what was heard`() = runBlocking {
        val phone = Phone(this, login("mode"))
        val songs = tracks(phone).take(3)
        phone.startActive()
        phone.sync.playContext(songs, 0, PlayerContext("tracks"))
        phone.waitUntil("the server knows it") { phone.sync.active }
        phone.sync.part()
        phone.cut = true
        phone.stream.stop()
        phone.connectivity.switchOfflineMode(true)
        assertTrue(phone.model.isPlaying)
        val given = phone.api.get<PlayerSession>("/api/player")
        assertTrue(given.active == null && !given.isPlaying)
        phone.sync.next()
        phone.sync.pause()
        phone.cut = false
        phone.connectivity.switchOfflineMode(false)
        phone.stream.start()
        phone.waitUntil("back") { phone.connectivity.online }
        delay(500)
        val after = phone.api.get<PlayerSession>("/api/player")
        assertTrue(after.index == 1 && !after.isPlaying)
        assertEquals(1, phone.model.index)
        phone.stop()
    }

    @Test
    fun `a party of two`() = runBlocking {
        val one = Phone(this, login("host"))
        val two = Phone(this, login("friend"))
        one.startActive()
        two.start()
        for (phone in listOf(one, two)) if (phone.party.party != null) phone.party.leave(forAll = true)
        val songs = tracks(one)
        val ids = songs.map(Track::id)
        one.sync.playContext(songs.take(3), 0, PlayerContext("tracks"))
        one.waitUntil("the own music") { one.sync.active && one.model.isPlaying }

        one.party.start(open = false)
        assertTrue(one.model.role == PlayerRole.PARTY && one.party.party?.host?.username == "host")
        one.waitUntil("the queue of the host") { one.queueIds == ids.take(3) }
        val friend = one.api.get<List<UserRef>>("/api/party/users").first { it.username == "friend" }
        one.party.change("POST", "/invitations", buildJsonObject { putJsonArray("user_ids") { add(friend.id) } })
        two.waitUntil("invited") { two.party.invitations.isNotEmpty() }
        two.party.accept(two.party.invitations[0])
        two.waitUntil("sees the party") { two.model.role == PlayerRole.PARTY && two.queueIds == one.queueIds }
        one.waitUntil("sees the friend") { one.party.party?.members?.size == 2 }

        two.party.setSpeaking(true)
        one.party.setSpeaking(true)
        assertTrue(two.party.speaking)
        if (!one.model.isPlaying) one.sync.play()
        two.waitUntil("both play the same at the same time") {
            val (a, b) = listOf(one.party.party, two.party.party)
            a?.startAtMs != null && a.startAtMs == b?.startAtMs && a.entryId == b.entryId && b.nextEntryId != null
        }

        two.sync.playContext(songs, 7, PlayerContext("tracks"))
        one.waitUntil("a tap adds the song") { one.model.queue.size == 4 && one.model.upcomingQueued == 1 }
        assertTrue(one.queueIds[1] == ids[7] && one.model.index == 0)
        assertEquals("friend", one.party.entries[1].addedBy?.name)
        two.waitUntil("says so") { two.messages == listOf(PartyMessage.Added(songs[7].title)) }
        // Both skip at once: one song is skipped.
        one.sync.next()
        two.sync.next()
        one.waitUntil("one song further") { one.model.current?.id == ids[7] }
        delay(400)
        assertTrue(one.model.current?.id == ids[7] && two.model.current?.id == ids[7])
        two.sync.seek(10_000)
        one.waitUntil("seek") { one.model.positionMs in 10_000..14_000 }
        one.sync.move(3, 2)
        two.waitUntil("moved") { two.queueIds.takeLast(2) == listOf(ids[2], ids[1]) }
        two.sync.remove(3)
        one.waitUntil("removed") { one.model.queue.size == 3 }
        one.sync.setShuffle(ShuffleMode.ON)
        two.sync.setRepeat(Repeat.ALL)
        one.party.setCrossfade(5)
        two.waitUntil("the modes are the same for both") {
            two.model.shuffle && one.model.repeat == Repeat.ALL && one.party.party?.crossfadeS == 5 &&
                (two.party.party?.overlapMs ?: 0.0) > 0
        }
        one.sync.pause()
        two.waitUntil("paused") { !two.model.isPlaying }

        two.party.leave()
        assertTrue(two.model.role != PlayerRole.PARTY && !two.party.speaking)
        one.waitUntil("alone again") { one.party.party?.members?.size == 1 }
        one.party.leave(forAll = true)
        one.waitUntil("the own queue is back") { one.model.role == PlayerRole.LOCAL && one.queueIds == ids.take(3) }
        one.sync.play()
        one.waitUntil("and plays") { one.sync.active && one.model.isPlaying }
        one.sync.pause()
        one.waitUntil("paused at the end") { !one.model.isPlaying }
        one.stop()
        two.stop()
    }
}
