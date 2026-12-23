package app.betterspotify.player

import app.betterspotify.net.Connectivity
import app.betterspotify.net.Track
import app.betterspotify.party.PartyPlayer
import app.betterspotify.party.PartySync

/** What the player needs to know of the user's settings. */
data class SoundSettings(val normalize: Boolean, val crossfadeMs: Long)

/**
 * Keeps [core] and the session the same: what changes in the model is played, and what the player does by itself becomes an
 * action of the session. In a party [partyPlayer] does the first half. Main thread only.
 */
class PlayerEngine(
    private val core: PlayerCore,
    private val sync: PlayerSync,
    private val party: PartySync,
    private val partyPlayer: PartyPlayer,
    private val connectivity: Connectivity,
    private val settings: () -> SoundSettings,
    private val isDownloaded: (Track) -> Boolean,
    private val onMissingFile: (String) -> Unit,
    private val onCount: (Play) -> Unit,
    /** This device became silent for good, or makes sound again. */
    private val onRelease: () -> Unit,
) : PlayerEvents {
    private val model get() = sync.model

    /** What the player has. */
    private var queue: List<Track>? = null
    private var seeks = -1

    /** The current track while another device played it. */
    private var remoteTrackId: Long? = null

    /** An event of the player is written to the session, and nobody has to tell the player about it. */
    private var busy = false

    fun update() {
        if (busy) return
        when (model.role) {
            PlayerRole.LOCAL -> updateOwn()
            PlayerRole.REMOTE -> {
                remoteTrackId = model.current?.id
                release()
            }
            PlayerRole.PARTY -> {
                queue = null
                val now = party.view
                if (party.speaking && now != null) {
                    partyPlayer.update(now, party.entries, party.receivedAt, model.volume, settings().normalize)
                } else {
                    partyPlayer.stop()
                    release()
                }
            }
        }
    }

    private fun release() {
        queue = null
        if (core.entries.isNotEmpty()) onRelease()
    }

    private fun updateOwn() {
        partyPlayer.stop()
        val track = model.current ?: return release()
        // The player may have let go of everything after a long pause.
        val fresh = queue == null || core.entries.isEmpty()
        val (normalize, crossfadeMs) = settings()
        val changedQueue = model.queue.takeIf { fresh || it !== queue }
        val jumped = seeks != model.seeks
        queue = model.queue
        seeks = model.seeks
        core.show(
            Wanted(
                queue = changedQueue?.map(Track::toEntry),
                index = model.index,
                playing = model.isPlaying,
                positionMs = model.positionMs.takeIf { fresh || jumped },
                repeat = model.repeat,
                volume = model.volume,
                normalize = normalize,
                crossfadeMs = crossfadeMs,
                // The play began on another device, which may have counted it already.
                takeover = remoteTrackId == track.id,
            ),
        )
        remoteTrackId = null
    }

    private inline fun follow(write: () -> Unit) {
        busy = true
        try {
            write()
        } finally {
            busy = false
        }
        // The player is there already.
        seeks = model.seeks
        // The queue went round and lost what the user had queued, or the rules go on with another track.
        update()
    }

    // --- from the player -----------------------------------------------------------------------------------

    override fun onEnded() {
        if (model.role == PlayerRole.LOCAL) follow(sync::ended)
    }

    override fun onBroken() {
        if (model.role == PlayerRole.LOCAL) sync.skipBroken()
    }

    override fun onFailed() {
        if (model.role == PlayerRole.LOCAL) sync.tracksFailed()
    }

    override fun onUnreachable(): Boolean {
        if (model.role != PlayerRole.LOCAL) return false
        val next = sync.nextTrack
        if (next != null && next.id != model.current?.id && isDownloaded(next)) {
            sync.skipBroken()
            return true
        }
        if (!connectivity.offlineMode) return false
        sync.notDownloaded()
        return true
    }

    override fun onInterruption(interruption: Interruption, playing: Boolean) = when (model.role) {
        PlayerRole.LOCAL -> if (playing != model.isPlaying) follow { if (playing) sync.play() else sync.pause() } else Unit
        PlayerRole.PARTY -> partyPlayer.interrupted(interruption, playing)
        PlayerRole.REMOTE -> Unit
    }

    override fun onPosition(positionMs: Long, durationMs: Long) = sync.setPosition(positionMs, durationMs)

    override fun onWaiting(waiting: Boolean) {
        if (model.role == PlayerRole.LOCAL) sync.setWaiting(waiting)
    }

    override fun onMissing(youtubeId: String) = onMissingFile(youtubeId)

    override fun onPlay(play: Play) = onCount(play)
}
