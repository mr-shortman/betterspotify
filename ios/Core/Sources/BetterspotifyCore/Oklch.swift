/// The colors of `docs/design.md` §2: a hue and a tint, everything else is fixed.
import Foundation

public struct RGB: Equatable, Sendable {
    public var red: Double
    public var green: Double
    public var blue: Double

    /// `oklch(lightness chroma hue)` as sRGB; what the screen cannot show is cut off per channel.
    public init(lightness: Double, chroma: Double, hue: Double) {
        let a = chroma * cos(hue * .pi / 180)
        let b = chroma * sin(hue * .pi / 180)
        let long = pow(lightness + 0.3963377774 * a + 0.2158037573 * b, 3)
        let medium = pow(lightness - 0.1055613458 * a - 0.0638541728 * b, 3)
        let short = pow(lightness - 0.0894841775 * a - 1.2914855480 * b, 3)
        red = Self.channel(4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short)
        green = Self.channel(-1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short)
        blue = Self.channel(-0.0041960863 * long - 0.7034186147 * medium + 1.7076147010 * short)
    }

    private static func channel(_ linear: Double) -> Double {
        let value = min(1, max(0, linear))
        return value <= 0.0031308 ? 12.92 * value : 1.055 * pow(value, 1 / 2.4) - 0.055
    }

    /// WCAG contrast.
    public func contrast(to other: RGB) -> Double {
        let (a, b) = (luminance, other.luminance)
        return (max(a, b) + 0.05) / (min(a, b) + 0.05)
    }

    private var luminance: Double {
        func linear(_ value: Double) -> Double {
            value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
    }
}

public enum ColorRole: CaseIterable, Sendable {
    case canvas, surface, raised, hover, text, muted, accent, onAccent, hero, heroEnd, danger
}

public struct Palette: Equatable, Sendable {
    public var hue: Double
    public var tint: Double
    public var dark: Bool

    public init(hue: Double, tint: Double, dark: Bool) {
        self.hue = hue
        self.tint = tint
        self.dark = dark
    }

    /// `setting` is `me.color`; `cover` is the color of the current track.
    public init(setting: String, cover: CoverColor?, dark: Bool) {
        let fixed: [String: (Double, Double)] = [
            "ocean": (232, 1), "honey": (85, 1), "coral": (28, 1), "fir": (160, 1), "lilac": (310, 1),
            "graphite": (250, 0.12),
        ]
        let (hue, tint) = fixed[setting] ?? cover.map { ($0.hue, $0.saturation) } ?? (232, 1)
        self.init(hue: hue, tint: tint, dark: dark)
    }

    public func rgb(_ role: ColorRole) -> RGB {
        if role == .danger { return RGB(lightness: dark ? 0.78 : 0.48, chroma: dark ? 0.13 : 0.17, hue: 25) }
        let (lightness, chroma) = dark ? Self.darkValues(role) : Self.lightValues(role)
        return RGB(lightness: lightness, chroma: chroma * tint, hue: hue)
    }

    private static func darkValues(_ role: ColorRole) -> (Double, Double) {
        switch role {
        case .canvas: (0.17, 0.028)
        case .surface: (0.215, 0.036)
        case .raised: (0.275, 0.046)
        case .hover: (0.33, 0.055)
        case .text: (0.97, 0.008)
        case .muted: (0.76, 0.03)
        case .accent: (0.82, 0.13)
        case .onAccent: (0.2, 0.05)
        case .hero: (0.42, 0.115)
        case .heroEnd: (0.29, 0.07)
        case .danger: (0.78, 0.13)
        }
    }

    private static func lightValues(_ role: ColorRole) -> (Double, Double) {
        switch role {
        case .canvas: (0.945, 0.022)
        case .surface: (0.985, 0.008)
        case .raised: (0.915, 0.035)
        case .hover: (0.87, 0.045)
        case .text: (0.22, 0.03)
        case .muted: (0.45, 0.035)
        case .accent: (0.48, 0.13)
        case .onAccent: (1, 0)
        case .hero: (0.85, 0.085)
        case .heroEnd: (0.92, 0.045)
        case .danger: (0.48, 0.17)
        }
    }
}
