package app.homejam

import app.homejam.net.ApiJson
import app.homejam.net.ArtistRef
import app.homejam.net.PlayerContext
import app.homejam.net.Repeat
import app.homejam.net.Track
import app.homejam.player.PlayState
import app.homejam.player.QueueRules
import app.homejam.player.ShuffleMode
import kotlinx.serialization.Serializable
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

fun track(id: Long, ready: Boolean = true, seconds: Int = 180) = Track(
    id, "yt$id", "Track $id", ArtistRef(1, "Artist"), durationS = seconds, status = if (ready) "ready" else "pending",
)

/** The queue rules shared with the web app, the server and the iOS app. */
class QueueRulesTest {
    @Serializable
    data class State(
        val queue: List<Long>? = null,
        val originalQueue: List<Long>? = null,
        val queued: List<Int>? = null,
        val index: Int? = null,
        val shuffle: Boolean? = null,
        val smartShuffle: Boolean? = null,
        val context: PlayerContext? = null,
        val repeat: Repeat? = null,
        val isPlaying: Boolean? = null,
        val positionMs: Long? = null,
    )

    @Serializable
    data class Command(
        val type: String,
        val trackIds: List<Long> = emptyList(),
        val index: Int = 0,
        val from: Int = -1,
        val to: Int = -1,
        val on: Boolean = false,
        val smart: Boolean = false,
        val mode: Repeat = Repeat.OFF,
        val positionMs: Long = 0,
        val part: String = "all",
        val context: PlayerContext = PlayerContext(),
    )

    @Serializable
    data class Case(
        val name: String,
        val state: State,
        val command: Command,
        val unready: List<Long> = emptyList(),
        val random: List<Double> = emptyList(),
        val expected: State,
    )

    @Test
    fun `follows the shared cases`() {
        val cases = ApiJson.decodeFromString<List<Case>>(shared("queue-cases.json"))
        assertTrue(cases.size >= 60)
        for (case in cases) check(case)
    }

    private fun check(case: Case) {
        fun tracks(ids: List<Long>) = ids.map { track(it, it !in case.unready) }
        val start = PlayState(
            tracks(case.state.queue.orEmpty()), case.state.originalQueue?.let(::tracks), case.state.queued.orEmpty(),
            case.state.index ?: -1, case.state.context ?: PlayerContext(), case.state.isPlaying == true, case.state.positionMs ?: 0,
            case.state.shuffle == true, case.state.repeat ?: Repeat.OFF, smartShuffle = case.state.smartShuffle == true,
        )
        val random = ArrayDeque(case.random)
        val rules = QueueRules { random.removeFirstOrNull() ?: 0.0 }
        val command = case.command
        val added = tracks(command.trackIds)
        val state = when (command.type) {
            "play_context" -> rules.playContext(start, added, command.index, command.context)
            "play_next" -> rules.playNext(start, added)
            "add_to_queue" -> rules.addToQueue(start, added)
            "start_radio" -> rules.startRadio(start, added.single()).also { assertEquals(PlayerContext("radio", added.single().id), it.context) }
            "shuffle" -> rules.setShuffle(
                start, if (!command.on) ShuffleMode.OFF else if (command.smart) ShuffleMode.SMART else ShuffleMode.ON,
            )
            "accept_suggestion" -> rules.acceptSuggestion(start, added.single().id, command.context)
            "repeat" -> start.copy(repeat = command.mode)
            "remove" -> rules.remove(start, command.index)
            "move" -> rules.move(start, command.from, command.to)
            "jump" -> rules.jump(start, command.index)
            "clear" -> rules.clearUpcoming(start, QueueRules.Part.valueOf(command.part.uppercase()))
            "seek" -> rules.seek(start, command.positionMs)
            "play" -> rules.play(start)
            "pause" -> rules.pause(start)
            "next" -> rules.next(start)
            "previous" -> rules.previous(start)
            "ended" -> rules.ended(start)
            else -> error("Unknown command ${command.type}")
        }
        val expected = case.expected
        expected.queue?.let { assertEquals(case.name, it, state.queue.map(Track::id)) }
        expected.originalQueue?.let { assertEquals(case.name, it, state.originalQueue?.map(Track::id)) }
        expected.queued?.let { assertEquals(case.name, it, state.queued) }
        expected.index?.let { assertEquals(case.name, it, state.index) }
        expected.shuffle?.let {
            assertEquals(case.name, it, state.shuffle)
            if (!it) assertNull(case.name, state.originalQueue)
        }
        expected.smartShuffle?.let { assertEquals(case.name, it, state.smartShuffle) }
        expected.repeat?.let { assertEquals(case.name, it, state.repeat) }
        expected.isPlaying?.let { assertEquals(case.name, it, state.isPlaying) }
        expected.positionMs?.let { assertEquals(case.name, it, state.positionMs) }
    }

    private fun QueueRules(random: () -> Double) = QueueRules(online = true, isPlayable = Track::isReady, random = random)

    private val offline = QueueRules(online = false, isPlayable = { it.id in setOf(1L, 4L) })

    @Test
    fun `play begins with any playable track when shuffle is on`() {
        val tracks = listOf(track(1, ready = false), track(2), track(3), track(4))
        val rules = QueueRules { 0.5 }
        assertEquals(0, rules.firstOf(PlayState(), tracks))
        assertEquals(2, rules.firstOf(PlayState(shuffle = true), tracks))
        assertEquals(0, rules.firstOf(PlayState(shuffle = true), emptyList()))
    }

    @Test
    fun `a long list is shuffled as a whole`() {
        val state = QueueRules().playContext(PlayState(shuffle = true), (1L..3000).map(::track), 1500, PlayerContext())
        assertEquals(1501L, state.current?.id)
        assertEquals(1000, state.queue.size)
        assertTrue(state.queue.any { it.id > 2500 } && state.queue.any { it.id < 500 })
        assertEquals(state.queue.map(Track::id).sorted(), state.originalQueue?.map(Track::id))
    }

    @Test
    fun `only downloaded tracks play without a connection`() {
        val state = offline.playContext(PlayState(), (1L..4).map(::track), 1, PlayerContext())
        assertEquals(listOf(1L, 4L), state.queue.map(Track::id))
        val all = PlayState(queue = (1L..4).map(::track), index = 0)
        assertEquals(3, offline.ended(all).index)
        assertEquals(0, offline.previous(all.copy(index = 3)).index)
        assertEquals(0, offline.previous(all).index)
    }
}
