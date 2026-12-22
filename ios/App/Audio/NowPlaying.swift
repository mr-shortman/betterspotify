/// Lock screen, Control Center, headphone buttons.
import BetterspotifyCore
import MediaPlayer

@MainActor
final class NowPlaying {
    private unowned let account: Account
    private var artworkFor: String?
    private var artwork: MPMediaItemArtwork?

    init(account: Account) {
        self.account = account
        let center = MPRemoteCommandCenter.shared()
        handle(center.playCommand) { $0.play() }
        handle(center.pauseCommand) { $0.pause() }
        handle(center.togglePlayPauseCommand) { $0.toggle() }
        handle(center.nextTrackCommand) { $0.next() }
        handle(center.previousTrackCommand) { $0.previous() }
        center.changePlaybackPositionCommand.removeTarget(nil)
        center.changePlaybackPositionCommand.addTarget { [weak account] event in
            guard let event = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            let position = Int(event.positionTime * 1000)
            Task { @MainActor in account?.sync.seek(toMs: position) }
            return .success
        }
    }

    private func handle(_ command: MPRemoteCommand, _ run: @escaping @MainActor (PlayerSync) -> Void) {
        command.removeTarget(nil)
        command.addTarget { [weak account] _ in
            Task { @MainActor in
                if let account { run(account.sync) }
            }
            return .success
        }
    }

    func update() {
        let model = account.player
        guard model.role == .local, let track = model.current else { return clear() }
        loadArtwork(track)
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: track.title,
            MPMediaItemPropertyArtist: track.artist.name,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: Double(model.positionMs) / 1000,
            MPNowPlayingInfoPropertyPlaybackRate: model.isPlaying && !model.waitingForNetwork ? 1.0 : 0.0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0,
        ]
        if let album = track.album { info[MPMediaItemPropertyAlbumTitle] = album.title }
        if model.durationMs > 0 { info[MPMediaItemPropertyPlaybackDuration] = Double(model.durationMs) / 1000 }
        if let artwork, artworkFor == track.youtubeId { info[MPMediaItemPropertyArtwork] = artwork }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        MPNowPlayingInfoCenter.default().playbackState = model.isPlaying ? .playing : .paused
    }

    func clear() {
        guard MPNowPlayingInfoCenter.default().nowPlayingInfo != nil else { return }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    private func loadArtwork(_ track: Track) {
        guard artworkFor != track.youtubeId else { return }
        artworkFor = track.youtubeId
        artwork = nil
        guard track.hasCover else { return }
        Task {
            guard let image = await account.images.cover(track.youtubeId, large: true), artworkFor == track.youtubeId
            else { return }
            artwork = Self.artwork(image)
            update()
        }
    }

    /// The system asks for the picture on a thread of its own.
    nonisolated private static func artwork(_ image: UIImage) -> MPMediaItemArtwork {
        MPMediaItemArtwork(boundsSize: image.size) { _ in image }
    }
}
