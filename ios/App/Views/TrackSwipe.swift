import HomejamCore
import SwiftUI
import UIKit

/// Swiping sideways over the player changes the track: to the left the next one, to the right the one before. What shows
/// the track follows the finger, and its neighbor comes in from the side. Port of `frontend/src/player/TrackSwipe.tsx`.
@MainActor @Observable
final class TrackSwipe {
    fileprivate(set) var offset: CGFloat = 0
    /// From the first movement until everything rests again; the neighbors are only drawn then.
    private(set) var isMoving = false
    /// Counts the changed tracks, for the tick under the finger.
    private(set) var changes = 0
    /// The way from one track to the next.
    @ObservationIgnored fileprivate var span: CGFloat = 1
    @ObservationIgnored private var isLeaving = false

    private static let animation = Animation.snappy(duration: 0.22)
    /// In points per second; faster than this a short swipe is enough.
    private static let quick: CGFloat = 500

    func pan(_ sync: PlayerSync, _ player: PlayerModel) -> SidewaysPan {
        SidewaysPan(
            onMove: { self.move(to: $0, sync) },
            onEnd: { self.end(at: $0, velocity: $1, sync, player) })
    }

    private func move(to x: CGFloat, _ sync: PlayerSync) {
        guard !isLeaving else { return }
        isMoving = true
        let neighbors = sync.neighbors
        // Without a neighbor on that side the finger only pulls a little.
        offset = (x < 0 ? neighbors.after : neighbors.before) == nil ? x * 0.3 : x
    }

    private func end(at x: CGFloat, velocity: CGFloat?, _ sync: PlayerSync, _ player: PlayerModel) {
        guard isMoving, !isLeaving else { return }
        isLeaving = true
        let forward = x < 0
        let neighbors = sync.neighbors
        let along = (velocity ?? 0) * (forward ? -1 : 1)
        let enough = abs(x) > span * 0.3 ? along > -Self.quick : abs(x) > 24 && along > Self.quick
        guard velocity != nil, enough, (forward ? neighbors.after : neighbors.before) != nil else { return goBack() }
        animate(to: forward ? -span : span) {
            let old = (player.index, player.current?.id)
            self.changes += 1
            if forward { sync.next() } else { sync.previousTrack() }
            Task {
                // A party answers in a moment, the own queue at once.
                for _ in 0..<30 where old == (player.index, player.current?.id) {
                    try? await Task.sleep(for: .milliseconds(50))
                }
                if old == (player.index, player.current?.id) { self.goBack() } else { self.rest() }
            }
        }
    }

    private func animate(to target: CGFloat, then done: @escaping () -> Void) {
        guard !UIAccessibility.isReduceMotionEnabled else {
            offset = target
            return done()
        }
        withAnimation(Self.animation, completionCriteria: .logicallyComplete) { offset = target } completion: { done() }
    }

    private func goBack() { animate(to: 0) { self.rest() } }

    private func rest() {
        offset = 0
        isMoving = false
        isLeaving = false
    }
}

/// Shows the current track, and its neighbors while it is swiped.
struct TrackStrip<Content: View>: View {
    let swipe: TrackSwipe
    let track: Track
    /// The way to the next track; without it the width of the strip.
    var span: CGFloat?
    /// The second value says whether it is the current track.
    @ViewBuilder let content: (Track, Bool) -> Content
    @Environment(Account.self) private var account

    var body: some View {
        content(track, true)
            .overlay {
                if swipe.isMoving {
                    let neighbors = account.sync.neighbors
                    if let before = neighbors.before { content(before, false).offset(x: -swipe.span) }
                    if let after = neighbors.after { content(after, false).offset(x: swipe.span) }
                }
            }
            .offset(x: swipe.offset)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
                swipe.span = max(1, span ?? width + 16)
            }
    }
}

/// A pan that begins only sideways. Taps, and pulling the player down, stay with the system.
struct SidewaysPan: UIGestureRecognizerRepresentable {
    let onMove: (CGFloat) -> Void
    /// The way and the speed; without a speed the system ended it.
    let onEnd: (CGFloat, CGFloat?) -> Void

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: pan.view)
            return abs(velocity.x) > abs(velocity.y)
        }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        return pan
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        let x = recognizer.translation(in: recognizer.view).x
        switch recognizer.state {
        case .began, .changed: onMove(x)
        case .ended: onEnd(x, recognizer.velocity(in: recognizer.view).x)
        case .cancelled, .failed: onEnd(x, nil)
        default: break
        }
    }
}
