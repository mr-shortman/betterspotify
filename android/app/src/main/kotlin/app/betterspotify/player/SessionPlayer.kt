package app.betterspotify.player

import androidx.annotation.OptIn
import androidx.media3.common.ForwardingSimpleBasePlayer
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture

/**
 * What the notification, headphones, cars and watches see: ExoPlayer with the buttons of the app. "Next" also works on
 * the last track, and waiting for the network looks like loading instead of like an error.
 */
@OptIn(UnstableApi::class)
class SessionPlayer(
    private val core: PlayerCore,
    exo: ExoPlayer,
    /** null when nobody is logged in. */
    private val sync: () -> PlayerSync?,
) : ForwardingSimpleBasePlayer(exo) {
    init {
        core.listeners += { invalidateState() }
    }

    override fun getState(): State {
        val state = super.getState()
        val commands = state.availableCommands.buildUpon()
            // The queue, its order and the repeat mode belong to the session.
            .removeAll(
                Player.COMMAND_CHANGE_MEDIA_ITEMS,
                Player.COMMAND_SET_MEDIA_ITEM,
                Player.COMMAND_SET_REPEAT_MODE,
                Player.COMMAND_SET_SHUFFLE_MODE,
                Player.COMMAND_SET_SPEED_AND_PITCH,
            )
        if (core.entries.isNotEmpty()) {
            commands.addAll(
                Player.COMMAND_SEEK_TO_NEXT,
                Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
                Player.COMMAND_SEEK_TO_PREVIOUS,
                Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
            )
        }
        val builder = state.buildUpon().setAvailableCommands(commands.build())
        if (core.waiting) builder.setPlayerError(null).setPlaybackState(Player.STATE_BUFFERING)
        return builder.build()
    }

    override fun handleSetPlayWhenReady(playWhenReady: Boolean): ListenableFuture<*> {
        sync()?.let { if (playWhenReady) it.play() else it.pause() }
        return Futures.immediateVoidFuture()
    }

    override fun handleStop(): ListenableFuture<*> {
        sync()?.pause()
        return Futures.immediateVoidFuture()
    }

    override fun handleSeek(mediaItemIndex: Int, positionMs: Long, seekCommand: Int): ListenableFuture<*> {
        val sync = sync() ?: return Futures.immediateVoidFuture()
        when (seekCommand) {
            Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM -> sync.next()
            Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> sync.previous()
            Player.COMMAND_SEEK_TO_MEDIA_ITEM -> if (mediaItemIndex != core.index) sync.jump(mediaItemIndex) else sync.seek(positionMs)
            else -> sync.seek(positionMs)
        }
        return Futures.immediateVoidFuture()
    }
}
