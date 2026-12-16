// swift-tools-version: 5.9
import PackageDescription

// The protocol core shared by the SyncWave iPhone app and its ReplayKit broadcast extension.
// Pure Swift (Foundation only) so it builds and verifies on macOS without Xcode projects or a device:
//   swift run vector-check      # replays the golden vectors produced by the TypeScript implementation
let package = Package(
    name: "SyncWaveKit",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [.library(name: "SyncWaveKit", targets: ["SyncWaveKit"])],
    targets: [
        .target(name: "SyncWaveKit"),
        .executableTarget(name: "vector-check", dependencies: ["SyncWaveKit"]),
        .executableTarget(name: "relay-smoke", dependencies: ["SyncWaveKit"]),
        .executableTarget(name: "dsp-check", dependencies: ["SyncWaveKit"]),
        .executableTarget(name: "listener-check", dependencies: ["SyncWaveKit"]),
        .executableTarget(name: "listener-smoke", dependencies: ["SyncWaveKit"]),
    ]
)
