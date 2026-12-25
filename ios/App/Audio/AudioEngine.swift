/// Makes the sound: follows `PlayerModel` and reports back through `PlayerSync`. The next track waits in the queue of
/// the player, so one goes into the other without a gap. For a crossfade it waits in a second player: shortly before the
/// end of a track the two change places, and the old one plays its track to the end.
import AVFoundation
import HomejamCore

@MainActor
final class AudioEngine {
    private struct Slot {
        let item: AVPlayerItem
        let track: Track
        let isLocal: Bool
        let lossless: Bool
        /// In the second player, for a crossfade.
        let isSpare: Bool

        func matches(_ track: Track) -> Bool {
            self.track.id == track.id && self.track.youtubeId == track.youtubeId
        }
    }

    /// The track before, which still sounds in the second player.
    private struct Fade {
        let track: Track
        let startedAt: ContinuousClock.Instant
        let ms: Int
        let steps: Task<Void, Never>
    }

    /// With less than this left the next track no longer waits for its file.
    private static let streamFromMs = 15_000

    private unowned let account: Account
    private var player = AVQueuePlayer()
    private var spare = AVQueuePlayer()
    private var fade: Fade?
    /// Waits for the moment in which the crossfade begins.
    private var upcoming: Task<Void, Never>?
    /// The next change of tracks is a crossfade of this length.
    private var fadesFor: Int?
    private let nowPlaying: NowPlaying
    private let sound: SoundSession
    private var current: Slot?
    private var next: Slot?
    private var seeks = -1
    /// Where to go once the item can be played.
    private var startAt: Int?
    private var seeking = 0
    /// The player goes to its next item by itself.
    private var advancing = false
    private var needsReload = false
    private var errors = 0
    private var failedFlac = Set<String>()
    private var interrupted = false
    private var wasRemote = false
    private var updating = false
    private var counter = PlayCounter()
    private var observers: [NSObjectProtocol] = []
    private var observations: [NSKeyValueObservation] = []
    private var itemObservation: NSKeyValueObservation?
    private var timeObservers: [(player: AVQueuePlayer, observer: Any)] = []

    private var model: PlayerModel { account.player }
    private var sync: PlayerSync { account.sync }

    init(account: Account, sound: SoundSession) {
        self.account = account
        self.sound = sound
        nowPlaying = NowPlaying(account: account)
        for player in [player, spare] {
            let observer = player.addPeriodicTimeObserver(
                forInterval: CMTime(value: 1, timescale: 2), queue: .main
            ) { [weak self, weak player] time in
                MainActor.assumeIsolated {
                    if let self, player === self.player { self.tick(time) }
                }
            }
            timeObservers.append((player, observer))
            observations.append(
                player.observe(\.timeControlStatus) { [weak self] player, _ in
                    Task { @MainActor in
                        if let self, player === self.player { self.statusChanged() }
                    }
                })
        }
        observe(AVPlayerItem.didPlayToEndTimeNotification) { [weak self] note in
            if let item = note.object as? AVPlayerItem { self?.playedToEnd(item) }
        }
        observe(AVPlayerItem.failedToPlayToEndTimeNotification) { [weak self] note in
            if let item = note.object as? AVPlayerItem { self?.failed(item) }
        }
        observe(AVAudioSession.interruptionNotification) { [weak self] in self?.interruption($0) }
        observe(AVAudioSession.routeChangeNotification) { [weak self] in self?.routeChanged($0) }
        observe(AVAudioSession.mediaServicesWereResetNotification) { [weak self] _ in
            self?.sound.lost()
            self?.reload()
        }
    }

    private func observe(_ name: Notification.Name, _ run: @escaping @MainActor (Notification) -> Void) {
        observers.append(
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { note in
                MainActor.assumeIsolated { run(note) }
            })
    }

    func stop() {
        endFade()
        player.pause()
        player.removeAllItems()
        spare.removeAllItems()
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        for (player, observer) in timeObservers { player.removeTimeObserver(observer) }
        timeObservers = []
        observations = []
        itemObservation = nil
        nowPlaying.clear()
        sound.end()
    }

    // MARK: - Following the model

    func update() {
        // Changes made in here call this function again.
        guard !updating else { return }
        updating = true
        defer { updating = false }

        guard model.role == .local else {
            endFade()
            if !wasRemote { player.pause() }
            wasRemote = true
            counter.stop()
            if account.party.speaking {
                nowPlaying.update()
            } else {
                nowPlaying.clear()
                sound.end()
            }
            return
        }
        guard let track = model.current else {
            endFade()
            player.removeAllItems()
            dropNext()
            current = nil
            counter.stop()
            nowPlaying.clear()
            return
        }

        guard account.mayPlay(track) else {
            stopAtForbidden()
            return
        }

        if let current, current.matches(track), !needsReload {
            if model.seeks != seeks {
                endFade()
                if model.positionMs == 0 { counter.start(track) }
                seek(toMs: model.positionMs)
            }
        } else if let next, next.matches(track), model.positionMs == 0, !needsReload {
            goToNext(next)
        } else {
            load(track)
        }
        seeks = model.seeks
        wasRemote = false
        applyVolume()

        if model.isPlaying {
            if player.rate == 0 { start() }
        } else {
            endFade()
            player.pause()
        }
        prepareNext()
        nowPlaying.update()
    }

    /// The offline mode is on and this track is not on the device.
    private func stopAtForbidden() {
        endFade()
        player.pause()
        player.removeAllItems()
        dropNext()
        current = nil
        (needsReload, wasRemote) = (false, false)
        counter.stop()
        nowPlaying.update()
        // Not now: `update` is still running and would not see the change.
        if model.isPlaying { Task { skipForbidden() } }
    }

    private func skipForbidden() {
        guard model.role == .local, model.isPlaying, let track = model.current, !account.mayPlay(track) else { return }
        if let next = sync.nextTrack, sync.isPlayable(next) { sync.skipBroken() } else { sync.notDownloaded() }
    }

    /// The offline mode begins: what comes from the server ends now. A downloaded track goes on from its file.
    func networkIsForbidden() {
        if next?.isLocal == false { dropNext() }
        endFade()
        account.recent.cancel()
        guard model.role == .local, current?.isLocal == false else { return }
        needsReload = true
        update()
    }

    private func prefersFlac(_ track: Track) -> Bool {
        track.sourceAudio?.flac == true && !failedFlac.contains(track.youtubeId)
    }

    private func makeSlot(_ track: Track, isSpare: Bool = false) -> Slot {
        let lossless = prefersFlac(track)
        let (item, isLocal) = account.playerItem(track, lossless: lossless)
        return Slot(item: item, track: track, isLocal: isLocal, lossless: lossless && !isLocal, isSpare: isSpare)
    }

    /// Nothing waits behind the current track any more.
    private func dropNext() {
        upcoming?.cancel()
        upcoming = nil
        if let next { (next.isSpare ? spare : player).remove(next.item) }
        next = nil
    }

    private func load(_ track: Track) {
        // Not twice at the same time: from here on it is a stream.
        account.recent.cancel()
        endFade()
        dropNext()
        let slot = makeSlot(track)
        player.removeAllItems()
        advancing = false
        needsReload = false
        current = slot
        startAt = model.positionMs > 0 ? model.positionMs : nil
        // The first position after a change of the device, or after a reload, was already listened to.
        counter.start(track, takenOverAt: model.positionMs)
        watch(slot.item)
        player.insert(slot.item, after: nil)
    }

    private func goToNext(_ slot: Slot) {
        let previous = current
        upcoming?.cancel()
        upcoming = nil
        endFade()
        current = slot
        next = nil
        startAt = nil
        counter.start(slot.track)
        watch(slot.item)
        if slot.isSpare {
            (player, spare) = (spare, player)
            if let ms = fadesFor, let previous {
                beginFade(of: previous.track, ms: ms)
            } else {
                spare.pause()
                spare.removeAllItems()
            }
        } else if advancing {
            advancing = false
            // Usually it is there already or comes in a moment.
            Task {
                try? await Task.sleep(for: .milliseconds(300))
                if current?.item === slot.item && player.currentItem === previous?.item { player.advanceToNextItem() }
            }
        } else if player.currentItem !== slot.item {
            player.advanceToNextItem()
        }
    }

    private func watch(_ item: AVPlayerItem) {
        itemObservation = item.observe(\.status, options: [.initial]) { [weak self] item, _ in
            Task { @MainActor in self?.itemChanged(item) }
        }
    }

    private func itemChanged(_ item: AVPlayerItem) {
        guard item === current?.item else { return }
        switch item.status {
        case .readyToPlay:
            let duration = item.duration.seconds
            if duration.isFinite && duration > 0 { sync.setDuration(ms: Int(duration * 1000)) }
            if let startAt {
                self.startAt = nil
                seek(toMs: startAt)
            }
            nowPlaying.update()
        case .failed: failed(item)
        default: break
        }
    }

    private func seek(toMs position: Int) {
        guard let item = current?.item else { return }
        guard item.status == .readyToPlay else {
            startAt = position
            return
        }
        seeking += 1
        item.seek(
            to: CMTime(value: Int64(position), timescale: 1000), toleranceBefore: .zero, toleranceAfter: .zero
        ) { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                self.seeking -= 1
                self.nowPlaying.update()
            }
        }
    }

    /// Puts the following track behind the current one, once that is well on its way.
    private func prepareNext() {
        let nearEnd = model.durationMs > 0 && model.positionMs * 2 > model.durationMs
        var wanted = nearEnd ? sync.nextTrack : nil
        if let track = wanted, track.id == current?.track.id || !sync.isPlayable(track) { wanted = nil }
        let fadeMs = wanted.map { overlapMs(into: $0) } ?? 0
        // Also when the user switched the crossfade on or off meanwhile.
        if let next, wanted.map(next.matches) != true || next.isSpare != (fadeMs > 0) { dropNext() }
        if wanted == nil { account.recent.cancel() }
        if next == nil, let wanted, let current, player.currentItem === current.item, fade == nil,
            isReady(wanted, fadeMs: fadeMs)
        {
            let slot = makeSlot(wanted, isSpare: fadeMs > 0)
            if slot.isSpare {
                spare.removeAllItems()
                spare.insert(slot.item, after: nil)
            } else {
                player.insert(slot.item, after: current.item)
            }
            next = slot
        }
        // Right after the end of a track the player is still about to go on by itself; it must not be stopped then.
        player.actionAtItemEnd = next?.isSpare != false && player.currentItem === current?.item ? .pause : .advance
        planFade(fadeMs)
    }

    // MARK: - Crossfade

    /// How long the current track overlaps with `track`; 0 without a crossfade.
    private func overlapMs(into track: Track) -> Int {
        let ms = Crossfade.length(
            seconds: account.me.crossfadeS ?? 0, durationMs: model.durationMs, nextDurationMs: track.durationMs)
        return ms >= Crossfade.minMs ? ms : 0
    }

    /// The position comes only twice a second, so the exact moment is waited for.
    private func planFade(_ ms: Int) {
        let untilFade = model.durationMs - ms - model.positionMs
        guard ms > 0, next?.isSpare == true, model.isPlaying, untilFade < 700 else {
            upcoming?.cancel()
            upcoming = nil
            return
        }
        guard upcoming == nil else { return }
        upcoming = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(max(0, untilFade)))
            guard let self, !Task.isCancelled else { return }
            self.upcoming = nil
            self.crossfade()
        }
    }

    /// The next track begins now. When it is not there yet, it begins after the end of this one, or a moment later with a
    /// shorter crossfade.
    private func crossfade() {
        guard model.role == .local, model.isPlaying, seeking == 0, fade == nil, let current, let next, next.isSpare,
            player.currentItem === current.item, player.timeControlStatus == .playing, next.item.status == .readyToPlay
        else { return }
        let left = (current.item.duration - player.currentTime()).seconds * 1000
        guard left.isFinite, left >= Double(Crossfade.minMs) else { return }
        fadesFor = Int(left)
        sync.ended()
        fadesFor = nil
    }

    private func beginFade(of track: Track, ms: Int) {
        let steps = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(40))
                guard let self, !Task.isCancelled, let fade = self.fade else { return }
                if fade.startedAt.duration(to: .now) >= .milliseconds(fade.ms) { self.endFade() } else { self.applyVolume() }
            }
        }
        fade = Fade(track: track, startedAt: .now, ms: ms, steps: steps)
    }

    /// The old track falls silent, usually because it is over.
    private func endFade() {
        guard let fade else { return }
        fade.steps.cancel()
        self.fade = nil
        spare.pause()
        spare.removeAllItems()
        applyVolume()
    }

    private func applyVolume() {
        let gains = fade.map { Crossfade.gains($0.startedAt.duration(to: .now) / .milliseconds($0.ms)) }
        if let current { player.volume = volume(current.track) * Float(gains?.incoming ?? 1) }
        if let fade, let gains { spare.volume = volume(fade.track) * Float(gains.outgoing) }
    }

    private func volume(_ track: Track) -> Float {
        Float(normalizedVolume(gainDb: track.gainDb, enabled: account.me.normalizeVolume))
    }

    /// The following track comes as a file, which stays for the next time (`RecentSongs`). Only when that takes too long,
    /// or does not work, it comes as a stream.
    private func isReady(_ track: Track, fadeMs: Int) -> Bool {
        // RecentSongs caches only the AAC representation.
        if prefersFlac(track) {
            account.recent.cancel()
            return true
        }
        if account.downloads.audioFile(track.youtubeId) != nil || account.recent.file(track.youtubeId) != nil { return true }
        if model.durationMs - fadeMs - model.positionMs > Self.streamFromMs && account.recent.fetch(track) { return false }
        account.recent.cancel()
        return true
    }

    // MARK: - What the player does

    private func start() {
        do { try sound.begin() } catch {
            Task { await sync.playBlocked() }
            return
        }
        interrupted = false
        player.play()
    }

    private func tick(_ time: CMTime) {
        guard model.role == .local, let current, player.currentItem === current.item, seeking == 0, startAt == nil,
            time.seconds.isFinite
        else { return }
        let position = max(0, Int(time.seconds * 1000))
        sync.setPosition(ms: position)
        guard model.isPlaying, player.timeControlStatus == .playing else { return }
        if position > 0 { errors = 0 }
        if let play = counter.advance(toMs: position) {
            account.count(play)
        }
        prepareNext()
    }

    private func statusChanged() {
        guard model.role == .local, model.isPlaying else { return }
        switch player.timeControlStatus {
        case .playing:
            sync.setWaiting(false)
            nowPlaying.update()
            Task { await sync.report() }
        case .waitingToPlayAtSpecifiedRate:
            nowPlaying.update()
            Task {
                guard await !account.connectivity.check(), current?.isLocal == false,
                    player.timeControlStatus == .waitingToPlayAtSpecifiedRate
                else { return }
                sync.setWaiting(true)
            }
        default: break
        }
    }

    private func playedToEnd(_ item: AVPlayerItem) {
        guard item === current?.item, model.role == .local else { return }
        advancing = next?.isSpare == false
        sync.ended()
        advancing = false
    }

    private func failed(_ item: AVPlayerItem) {
        if let next, item === next.item {
            if next.lossless { failedFlac.insert(next.track.youtubeId) }
            else if !next.isLocal { _ = account.recent.remove(next.track.youtubeId) }
            dropNext()
            return
        }
        guard item === current?.item, model.role == .local, let slot = current else { return }
        if slot.lossless {
            failedFlac.insert(slot.track.youtubeId)
            reload()
            return
        }
        if slot.isLocal {
            account.downloads.markBroken(slot.track.youtubeId)
            reload()
            return
        }
        // A broken copy: load it again.
        if account.recent.remove(slot.track.youtubeId) {
            reload()
            return
        }
        needsReload = true
        guard model.isPlaying else { return }
        Task {
            let online = await account.connectivity.check()
            guard item === current?.item, model.role == .local, model.isPlaying else { return }
            if online {
                errors += 1
                if errors >= 3 {
                    errors = 0
                    sync.tracksFailed()
                } else {
                    sync.skipBroken()
                }
            } else if let next = sync.nextTrack, sync.isPlayable(next) {
                sync.skipBroken()
            } else {
                sync.setWaiting(true)
            }
        }
    }

    private func reload() {
        guard current != nil else { return }
        needsReload = true
        update()
    }

    func connectionIsBack() {
        failedFlac.removeAll()
        guard model.role == .local, model.isPlaying, needsReload || model.waitingForNetwork else { return }
        sync.setWaiting(false)
        reload()
    }

    // MARK: - The system

    private func interruption(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
            let type = AVAudioSession.InterruptionType(rawValue: raw)
        else { return }
        if type == .began {
            sound.lost()
            guard model.role == .local, model.isPlaying else { return }
            sync.pause()
            interrupted = true
        } else if interrupted {
            interrupted = false
            let options = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            if AVAudioSession.InterruptionOptions(rawValue: options).contains(.shouldResume), model.role == .local {
                sync.play()
            }
        }
    }

    private func routeChanged(_ note: Notification) {
        let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt ?? 0
        // Headphones unplugged: the music must not come out of the phone.
        if AVAudioSession.RouteChangeReason(rawValue: raw) == .oldDeviceUnavailable, model.role == .local, model.isPlaying {
            sync.pause()
        }
    }
}
