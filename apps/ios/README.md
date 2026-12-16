# SyncWave for iPhone (host)

Lets an iPhone share the audio of **other apps** (YouTube, music apps, games…) to a SyncWave room, which browsers cannot do.

| Part | Status |
|---|---|
| `SyncWaveKit/`: protocol, clock sync, capture clock, Opus encoder, relay host client, resampler | **Built and verified on macOS** |
| `Broadcast/`, `App/`, `project.yml`: ReplayKit extension + SwiftUI app | **Written, not compiled** (needs full Xcode + a device) |

## Verify the library (no Xcode project, no device)

```bash
cd apps/ios/SyncWaveKit
swift run vector-check                    # byte-exact vs the TypeScript protocol (packages/shared/test-vectors)
swift run dsp-check                       # 44.1 kHz int16 mono -> 48 kHz stereo -> 20 ms frames -> Opus
npm run build -w @syncwave/server && node apps/ios/scripts/verify-swift-host.mjs   # real relay + independent listener
swift run listener-check                  # native listener core: timeline, drift, gaps, jump, chirp, Opus decode, join links
node apps/ios/scripts/verify-swift-listener.mjs   # Swift host -> relay -> Swift listener (decode + render)
```

## Build the app (needs Xcode 15+, an Apple developer team)

```bash
brew install xcodegen && cd apps/ios && xcodegen && open SyncWaveHost.xcodeproj
```
Set the team on both targets, add the **App Groups** capability (`group.com.syncwave.host`) to both, run on a real iPhone
(ReplayKit broadcasts do not run in the Simulator).

## Go/no-go spike (do this before investing in release work)

The extension has a hard memory limit (~50 MB) and must keep a 20 ms cadence for a whole movie. On a real device, broadcast a 30-minute
video and check: no jetsam kill, packet cadence steady (relay `/metrics`), listeners stay in sync. Known unknowns: how often iOS suspends
the extension on lock, and App Review wording for the screen-capture use case.

## Listening (join any room) and background playback

The **Listen** tab joins a room hosted from the web, a laptop, the desktop app, an Android phone or another iPhone
(paste the code or the room link). `SyncWaveKit` provides `RoomListener` (join, clock sync, reports, remote mute/volume/offset,
calibration chirp, reconnect), `OpusFrameDecoder`, `SyncRenderer` (capture-time timeline + drift control, a port of the web player),
`SyncPlayer` (AVAudioEngine; each callback tells the renderer the exact server time it will be heard) and `ListenSession`
(Now Playing / lock-screen controls). Background playback relies on `UIBackgroundModes: audio` (set in `project.yml`) and the
`.playback` audio session. Not verifiable without a device: real speaker/Bluetooth latency, interruptions (calls), long lock-screen runs.
