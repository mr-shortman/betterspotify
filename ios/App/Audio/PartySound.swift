/// Makes this device a speaker of a party: plays what the timeline of the server says, at the time it says. It never
/// changes the player; the server decides what plays. `AudioEngine` is for the own music and rests meanwhile.
import AVFoundation
import BetterspotifyCore

@MainActor
final class PartySound {
    /// A player with one loaded track; the next one waits in a second player.
    private final class Deck {
        let track: Track
        let player: AVPlayer
        let item: AVPlayerItem

        init(_ track: Track, _ item: AVPlayerItem) {
            self.track = track
            self.item = item
            item.audioTimePitchAlgorithm = .varispeed
            player = AVPlayer(playerItem: item)
            // Only then it starts at an exact time.
            player.automaticallyWaitsToMinimizeStalling = false
        }

        func plays(_ track: Track) -> Bool { self.track.id == track.id && self.track.youtubeId == track.youtubeId }
    }

    /// The next track gets ready this long before it is heard, so that it starts at the exact time.
    private static let aheadMs = 2500.0
    /// The old track is stopped at the latest this long after its end.
    private static let tailMs = 500.0
    /// Further away it starts again at the right place; nearer, the speed changes a little.
    private static let jumpMs = 150.0
    private static let correctFromMs = 12.0
    private static let goalMs = 4.0

    /// Above 0: this device is heard too late (Bluetooth), so it plays earlier.
    var offsetMs = UserDefaults.standard.double(forKey: "partyOffset") {
        didSet { UserDefaults.standard.set(offsetMs, forKey: "partyOffset") }
    }

    private unowned let account: Account
    private let sound: SoundSession
    private var line: PartyTimeline?
    private var current: Deck?
    private var spare: Deck?
    /// The track before, while it still plays to its end, and its line.
    private var outgoing: (deck: Deck, line: PartyTimeline)?
    private var fading: Task<Void, Never>?
    private var starting: Task<Void, Never>?
    /// When the last start is heard, on the clock of this device.
    private var startsAt = 0.0
    private var correcting = false
    private var watcher: Task<Void, Never>?
    private var observers: [NSObjectProtocol] = []

    init(account: Account, sound: SoundSession) {
        self.account = account
        self.sound = sound
    }

    /// The server announced something; nil is silence.
    func set(_ new: PartyTimeline?) {
        guard let new else { return stop() }
        if line == nil { begin() }
        // The server has not come to the next track yet; this device is ahead, and right when both mean the same one.
        if let outgoing, new.sounds(like: outgoing.line), new.leads(to: line) { return }
        let same = new.sounds(like: line)
        if !same { endOutgoing() }
        line = new
        load(new)
        if same && new.playing { return }
        starting?.cancel()
        starting = nil
        if new.playing { start() } else { current?.player.pause() }
    }

    private func begin() {
        observe(AVPlayerItem.didPlayToEndTimeNotification) { [weak self] note in
            guard let self, note.object as? AVPlayerItem === self.current?.item else { return }
            if let following = self.line?.following { self.set(following) }
        }
        observe(AVAudioSession.interruptionNotification) { [weak self] note in
            guard let self, let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt else { return }
            self.sound.lost()
            self.endOutgoing()
            if AVAudioSession.InterruptionType(rawValue: raw) == .ended, self.line?.playing == true { self.start() }
        }
        observe(AVAudioSession.routeChangeNotification) { [weak self] note in
            let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt ?? 0
            // Headphones unplugged: the music must not come out of the phone.
            guard let self, AVAudioSession.RouteChangeReason(rawValue: raw) == .oldDeviceUnavailable else { return }
            self.endOutgoing()
            self.current?.player.pause()
            self.account.attempt { try await self.account.party.setSpeaking(false) }
        }
        watcher = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(500))
                guard let self, !Task.isCancelled else { return }
                self.check()
            }
        }
    }

    private func observe(_ name: Notification.Name, _ run: @escaping @MainActor (Notification) -> Void) {
        observers.append(
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { note in
                MainActor.assumeIsolated { run(note) }
            })
    }

    func stop() {
        guard line != nil else { return }
        line = nil
        starting?.cancel()
        starting = nil
        watcher?.cancel()
        watcher = nil
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers = []
        endOutgoing()
        current?.player.pause()
        (current, spare) = (nil, nil)
        sound.end()
    }

    /// Loads the track also while paused, so that the start only has to play.
    private func load(_ line: PartyTimeline) {
        if current?.plays(line.item.track) != true {
            current?.player.pause()
            current = spare?.plays(line.item.track) == true ? spare : deck(line.item.track)
            spare = nil
        }
        if let next = line.next, spare?.plays(next.track) != true {
            spare = deck(next.track)
        }
        applyVolume()
    }

    /// The next track gets ready in the second player, and the current one plays to its end.
    private func advance(_ line: PartyTimeline) {
        guard outgoing == nil, let following = line.following, let old = current, let next = spare,
            next.plays(following.item.track), next.item.status == .readyToPlay
        else { return }
        outgoing = (old, line)
        current = next
        spare = nil
        self.line = following
        applyVolume()
        start()
        fading = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(40))
                guard let self, !Task.isCancelled, let outgoing = self.outgoing else { return }
                if self.heardMs > outgoing.line.overlapMs + Self.tailMs { self.endOutgoing() } else { self.applyVolume() }
            }
        }
    }

    /// The old track falls silent.
    private func endOutgoing() {
        fading?.cancel()
        fading = nil
        outgoing?.deck.player.pause()
        outgoing = nil
        applyVolume()
    }

    /// How long the current track should have been heard; negative before its start.
    private var heardMs: Double {
        guard let line, let zero = zero(line) else { return 0 }
        return ServerClock.local - zero
    }

    private func applyVolume() {
        let gains = outgoing?.line.gains(afterMs: heardMs) ?? (outgoing: 1, incoming: 1)
        if let current { current.player.volume = volume(current.track) * Float(gains.incoming) }
        if let outgoing { outgoing.deck.player.volume = volume(outgoing.deck.track) * Float(gains.outgoing) }
    }

    private func deck(_ track: Track) -> Deck {
        let deck = Deck(track, account.playerItem(track).item)
        deck.player.volume = volume(track)
        return deck
    }

    private func volume(_ track: Track) -> Float {
        Float(normalizedVolume(gainDb: track.gainDb, enabled: account.me.normalizeVolume))
    }

    /// When position 0 is heard here, on the clock of this device.
    private func zero(_ line: PartyTimeline) -> Double? {
        account.party.clock.localTime(of: line.startAtMs).map { $0 - offsetMs }
    }

    private func start() {
        do { try sound.begin() } catch {
            // A phone call: the end of the interruption starts it again.
            return
        }
        starting?.cancel()
        starting = Task { [weak self] in
            await self?.startInTime()
            if !Task.isCancelled { self?.starting = nil }
        }
    }

    private func startInTime() async {
        var lead = 300.0
        while !Task.isCancelled, let line, line.playing, let current {
            guard let zero = zero(line), current.item.status == .readyToPlay,
                current.player.status == .readyToPlay,
                current.item.isPlaybackLikelyToKeepUp || current.item.isPlaybackBufferFull
            else {
                if current.item.status == .failed {
                    // The server was not reachable: load it again.
                    self.current = deck(line.item.track)
                    try? await Task.sleep(for: .seconds(2))
                }
                try? await Task.sleep(for: .milliseconds(40))
                continue
            }
            let at = max(zero, ServerClock.local + lead)
            let position = CMTime(seconds: (at - zero) / 1000, preferredTimescale: 48_000)
            if let duration = line.durationMs, at - zero >= duration { return }
            current.player.pause()
            _ = await current.player.seek(to: position, toleranceBefore: .zero, toleranceAfter: .zero)
            // Both need a player that stands still; another start may have taken over meanwhile.
            if Task.isCancelled || current.player.rate != 0 { return }
            _ = await current.player.preroll(atRate: 1)
            if Task.isCancelled { return }
            guard at - ServerClock.local > 20 else {
                // Loading took longer than planned.
                lead = min(3000, lead * 2)
                continue
            }
            startsAt = at
            correcting = false
            current.player.setRate(1, time: position, atHostTime: CMTime(seconds: at / 1000, preferredTimescale: 1_000_000))
            return
        }
    }

    /// Compares what is heard with the clock of the server.
    private func check() {
        guard let line, line.playing, starting == nil, sound.active, let current, let zero = zero(line) else { return }
        let now = ServerClock.local
        guard now > startsAt + 400 else { return }
        if let duration = line.durationMs, now - zero > duration - line.overlapMs - Self.aheadMs {
            advance(line)
            if self.line != line || now - zero > duration - 300 { return }
        }
        // It ran out of audio.
        guard current.player.rate > 0 else { return start() }
        let error = current.player.currentTime().seconds * 1000 - (ServerClock.local - zero)
        guard error.isFinite else { return }
        if abs(error) > Self.jumpMs { return start() }
        if abs(error) > Self.correctFromMs { correcting = true }
        if abs(error) < Self.goalMs { correcting = false }
        let rate = correcting ? Float(1 - max(-0.02, min(0.02, error / 1000))) : 1
        if current.player.rate != rate { current.player.rate = rate }
    }
}
