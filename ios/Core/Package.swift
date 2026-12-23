// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "HomejamCore",
    platforms: [.iOS("26.0"), .macOS("15.0")],
    products: [.library(name: "HomejamCore", targets: ["HomejamCore"])],
    targets: [
        .target(name: "HomejamCore", swiftSettings: [.swiftLanguageMode(.v5)]),
        .testTarget(
            name: "HomejamCoreTests", dependencies: ["HomejamCore"],
            swiftSettings: [.swiftLanguageMode(.v5)]),
    ]
)
