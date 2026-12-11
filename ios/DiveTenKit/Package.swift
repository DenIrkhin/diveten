// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "DiveTenKit",
    platforms: [.iOS("26.0"), .macOS("26.0")],
    products: [.library(name: "DiveTenKit", targets: ["DiveTenKit"])],
    targets: [
        .target(name: "DiveTenKit", resources: [.copy("dive-names.json")]),
        .testTarget(name: "DiveTenKitTests", dependencies: ["DiveTenKit"]),
    ],
    swiftLanguageModes: [.v6]
)
