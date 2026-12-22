// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "BetterspotifyCore",
    platforms: [.iOS("26.0"), .macOS("15.0")],
    products: [.library(name: "BetterspotifyCore", targets: ["BetterspotifyCore"])],
    targets: [
        .target(name: "BetterspotifyCore", swiftSettings: [.swiftLanguageMode(.v5)]),
        .testTarget(
            name: "BetterspotifyCoreTests", dependencies: ["BetterspotifyCore"],
            swiftSettings: [.swiftLanguageMode(.v5)]),
    ]
)
