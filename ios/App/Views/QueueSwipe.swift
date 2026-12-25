import HomejamCore
import SwiftUI

extension View {
    /// The swipe of every row with a song. A long one always queues it, in both directions. A short one to the right shows
    /// that button, a short one to the left also those that fit the place, which are `others`.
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
            .swipeActions(edge: .leading, allowsFullSwipe: true) { button }
            // The first button is the one that a long swipe triggers.
            .swipeActions(edge: .trailing, allowsFullSwipe: queue != nil) {
                button
                others
            }
    }

    @ViewBuilder private var button: some View {
        if let queue {
            Button("Add to queue", systemImage: "text.line.last.and.arrowtriangle.forward", action: queue)
                .tint(palette.swipe)
        }
    }
}

/// The system draws the symbols of these buttons white in both themes, so their grounds have to be dark in both.
extension Palette {
    var swipe: Color { Palette(hue: hue, tint: tint, dark: false)(.accent) }
    var swipeSecond: Color { Palette(hue: hue, tint: tint, dark: true)(.hover) }
}
