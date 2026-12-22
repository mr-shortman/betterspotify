/// The right to make sound, shared by the own player and the speaker of a party.
import AVFoundation

@MainActor
final class SoundSession {
    private(set) var active = false

    func begin() throws {
        guard !active else { return }
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playback, mode: .default, policy: .longFormAudio)
        try session.setActive(true)
        active = true
    }

    /// Lets other apps go on with their sound.
    func end() {
        guard active else { return }
        active = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    /// The system took it away.
    func lost() {
        active = false
    }
}
