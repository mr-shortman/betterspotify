/// Colors, type and shapes of `docs/design.md`.
import HomejamCore
import SwiftUI

extension EnvironmentValues {
    @Entry var palette = Palette(setting: "ocean", cover: nil, dark: true)
}

extension Palette {
    func callAsFunction(_ role: ColorRole) -> Color {
        let color = rgb(role)
        return Color(.sRGB, red: color.red, green: color.green, blue: color.blue)
    }

    var hero: LinearGradient {
        LinearGradient(colors: [self(.hero), self(.heroEnd)], startPoint: .topLeading, endPoint: .bottomTrailing)
    }
}

enum TextStyle {
    case page, section, title, second, small

    var font: Font {
        switch self {
        case .page: .custom("Instrument Sans", size: 30, relativeTo: .largeTitle).weight(.semibold)
        case .section: .custom("Instrument Sans", size: 20, relativeTo: .title3).weight(.semibold)
        case .title: .custom("Instrument Sans", size: 16, relativeTo: .body).weight(.semibold)
        case .second: .custom("Instrument Sans", size: 14, relativeTo: .subheadline)
        case .small: .custom("Instrument Sans", size: 12, relativeTo: .caption).weight(.medium)
        }
    }
}

extension View {
    func style(_ style: TextStyle) -> some View {
        font(style.font).tracking(style == .page ? -0.75 : style == .section ? -0.24 : 0)
    }

    /// The ground of every page.
    func page() -> some View { modifier(PageGround()) }

    /// A list without the look of the system: rows directly on the ground.
    func plainRow() -> some View {
        listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
            .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
    }
}

private struct PageGround: ViewModifier {
    @Environment(\.palette) private var palette

    func body(content: Content) -> some View {
        content
            .scrollContentBackground(.hidden)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(palette(.canvas).ignoresSafeArea())
            .foregroundStyle(palette(.text))
    }
}

/// Symbol and text next to each other. In a list the system would line the texts of all labels up in a column of its own,
/// which leaves a gap in a button, and no width at all for its text when the label has a `fixedSize`.
private struct ButtonLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 8) {
            configuration.icon
            configuration.title
        }
    }
}

/// Round button with the accent color.
struct MainButtonStyle: ButtonStyle {
    @Environment(\.palette) private var palette
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .labelStyle(ButtonLabelStyle())
            .style(.title)
            .padding(.horizontal, 20)
            .frame(minHeight: 46)
            .foregroundStyle(palette(.onAccent))
            .background(palette(.accent), in: .capsule)
            .opacity(!enabled ? 0.4 : configuration.isPressed ? 0.75 : 1)
    }
}

/// Round button on a raised ground.
struct QuietButtonStyle: ButtonStyle {
    @Environment(\.palette) private var palette
    @Environment(\.isEnabled) private var enabled
    var active = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .labelStyle(ButtonLabelStyle())
            .style(.title)
            .padding(.horizontal, 14)
            .frame(minWidth: 46, minHeight: 46)
            .foregroundStyle(palette(active ? .canvas : .text))
            .background(palette(active ? .text : configuration.isPressed ? .hover : .raised), in: .capsule)
            .opacity(enabled ? 1 : 0.4)
    }
}

func duration(ms: Int) -> String {
    let seconds = max(0, ms) / 1000
    let (hours, minutes) = (seconds / 3600, seconds / 60 % 60)
    let rest = String(format: "%02d", seconds % 60)
    return hours > 0 ? "\(hours):\(String(format: "%02d", minutes)):\(rest)" : "\(minutes):\(rest)"
}

func longDuration(seconds: Int) -> String {
    Duration.seconds(seconds).formatted(.units(allowed: [.hours, .minutes], width: .abbreviated))
}
