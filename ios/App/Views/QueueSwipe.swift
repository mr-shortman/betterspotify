import HomejamCore
import SwiftUI
import UIKit

extension View {
    /// The swipe of every row with a song. A long one always queues it, in both directions. A short one to the right shows
    /// that button, a short one to the left also those that fit the place, which are `others`.
    /// The buttons are only symbols; VoiceOver reads their titles. The row itself needs `SwipedRowButtonStyle`.
    /// Without `queue` the song cannot join the queue; then a long swipe does nothing.
    func queueSwipe(_ queue: (() -> Void)?, @ViewBuilder others: () -> some View) -> some View {
        modifier(QueueSwipe(queue: queue, others: others()))
    }
}

private struct QueueSwipe<Others: View>: ViewModifier {
    let queue: (() -> Void)?
    let others: Others
    @Environment(\.palette) private var palette

    func body(content: Content) -> some View {
        content
            .swipeActions(edge: .leading, allowsFullSwipe: true) { button.swipeButtons() }
            // The first button is the one that a long swipe triggers.
            .swipeActions(edge: .trailing, allowsFullSwipe: queue != nil) {
                Group {
                    button
                    others
                }
                .swipeButtons()
            }
    }

    @ViewBuilder private var button: some View {
        if let queue {
            Button("Add to queue", systemImage: "text.line.last.and.arrowtriangle.forward", action: queue)
                .tint(palette.swipe)
        }
    }
}

private extension View {
    /// With any other style the system leaves the buttons out, also with one that the whole list has, as in the search.
    func swipeButtons() -> some View { labelStyle(.iconOnly).buttonStyle(.automatic) }
}

/// For every button in a row that can be swiped. The row moves along with the finger, so for a usual button the finger never
/// leaves it, and letting go after a swipe would press it: the song was queued and played at once.
struct SwipedRowButtonStyle: PrimitiveButtonStyle {
    func makeBody(configuration: Configuration) -> some View { SwipedRowButton(configuration: configuration) }
}

private struct SwipedRowButton: View {
    let configuration: PrimitiveButtonStyleConfiguration
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        configuration.label
            .gesture(StillTap { press() })
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { press() }
    }

    private func press() {
        if enabled { configuration.trigger() }
    }
}

/// A tap that no swipe and no scrolling can become: it waits until every pan at this place has given up. They all do that when
/// the finger is lifted without having moved, so the tap is not late.
private struct StillTap: UIGestureRecognizerRepresentable {
    let onTap: () -> Void

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizer(
            _ recognizer: UIGestureRecognizer, shouldRequireFailureOf other: UIGestureRecognizer
        ) -> Bool {
            other is UIPanGestureRecognizer
        }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UITapGestureRecognizer {
        let tap = UITapGestureRecognizer()
        tap.delegate = context.coordinator
        return tap
    }

    func handleUIGestureRecognizerAction(_ recognizer: UITapGestureRecognizer, context: Context) {
        if recognizer.state == .ended { onTap() }
    }
}

/// The system draws the symbols of these buttons white in both themes, so their grounds have to be dark in both.
extension Palette {
    var swipe: Color { Palette(hue: hue, tint: tint, dark: false)(.accent) }
    var swipeSecond: Color { Palette(hue: hue, tint: tint, dark: true)(.hover) }
}
