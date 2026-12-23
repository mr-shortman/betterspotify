package app.betterspotify

import app.betterspotify.net.AlbumDetail
import app.betterspotify.net.Api
import app.betterspotify.net.ApiException
import app.betterspotify.net.Artist
import app.betterspotify.net.ArtistDetail
import app.betterspotify.net.Connectivity
import app.betterspotify.net.Device
import app.betterspotify.net.HomeData
import app.betterspotify.net.Job
import app.betterspotify.net.JobDetail
import app.betterspotify.net.Login
import app.betterspotify.net.Me
import app.betterspotify.net.OfflineModeException
import app.betterspotify.net.Page
import app.betterspotify.net.PartyView
import app.betterspotify.net.PlayerContext
import app.betterspotify.net.PlayerSession
import app.betterspotify.net.Playlist
import app.betterspotify.net.PlaylistDetail
import app.betterspotify.net.Repeat
import app.betterspotify.net.SearchResult
import app.betterspotify.net.ServerStream
import app.betterspotify.net.SimilarTracks
import app.betterspotify.net.SoundSearchResult
import app.betterspotify.net.StreamEvent
import app.betterspotify.net.SyncEvent
import app.betterspotify.net.Track
import app.betterspotify.net.Transport
import app.betterspotify.net.UserRef
import app.betterspotify.net.YtMusicAlbum
import app.betterspotify.net.YtMusicSearchResult
import app.betterspotify.net.get
import app.betterspotify.net.request
import app.betterspotify.party.PartyMessage
import app.betterspotify.party.PartySync
import app.betterspotify.player.LocalSession
import app.betterspotify.player.PlayerModel
import app.betterspotify.player.PlayerRole
import app.betterspotify.player.PlayerSync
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
    private class Phone(scope: CoroutineScope, token: String, local: LocalSession? = null) : ServerStream.Handlers {
        val id = UUID.randomUUID().toString().replace("-", "")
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
        val sync = PlayerSync(model, transport, id, connectivity, this.scope, ::now, local, save = { saved = it })
        val party = PartySync(model, sync, transport, id, this.scope, ::now, messages::add)
        val stream = ServerStream(
            this.scope, transport, { api.events("/api/events?client_id=$id&device_id=$id&name=Test&type=phone&party=true") }, ::now, this,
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

        override fun isCurrent(answer: app.betterspotify.net.AliveAnswer) = sync.isCurrent(answer) && party.isCurrent(answer)
        override fun onLoggedOut() = Unit
        override fun onTrouble() = Unit

        suspend fun waitUntil(what: String, done: () -> Boolean) {
            repeat(80) {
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
        two.sync.setShuffle(true)
        one.waitUntil("shuffle") { one.model.shuffle && one.queueIds == two.queueIds }
        assertTrue(one.queueIds != songs.map(Track::id))
        two.sync.setShuffle(false)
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
        one.sync.setShuffle(true)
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
