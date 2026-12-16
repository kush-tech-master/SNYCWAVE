# SyncWave for Android (host)

Lets an Android phone share the audio of **other apps** (YouTube, music players, games…) to a SyncWave room, which browsers cannot do.

| Part | Status |
|---|---|
| `protocol/`: packet codec, clock sync, capture clock, room codes (pure Kotlin) + `VectorsTest` | **Written, not compiled/run here**: no Kotlin compiler or Android SDK on the build machine. The *same* algorithms are verified in TypeScript and, byte-for-byte, in Swift (`apps/ios`). |
| `app/`: Compose UI, `CaptureService` (MediaProjection + AudioPlaybackCapture), `OpusEncoder` (MediaCodec), `RelayHost` (OkHttp WebSocket) | **Written, not compiled/run here** |

## Build and test (Android Studio Ladybug+ or Gradle 8.9+, JDK 17, Android SDK 35)

```bash
cd apps/android
gradle :protocol:test         # replays packages/shared/test-vectors/protocol.json: must pass before anything else
gradle :app:assembleDebug     # app/build/outputs/apk/debug/app-debug.apk
```
If `VectorsTest` fails, the Kotlin port disagrees with the TypeScript wire format: fix the port, never the vectors.

## Things to check on a real phone first
- The platform Opus encoder (`audio/opus`) exists on Android 10+ but vendors differ: confirm packets decode in a browser listener
  (frame length 20 ms) and that `MediaCodec` does not buffer more than one frame (the capture-time FIFO in `CaptureService` assumes in-order, 1:1 output).
- Apps can opt out of capture (`allowAudioPlaybackCapture=false`; Netflix and Spotify do): they stream silence.
- Android 14 foreground-service rules (`mediaProjection` type) are handled in the manifest/service; verify on 14 and 15.
- Cleartext HTTP is allowed so a laptop running SyncWave Local on the LAN works; tighten with a network security config for a store release.

## Listening (join any room) and background playback

The **Listen** tab joins a room hosted from the web, a laptop, the desktop app, an iPhone or another Android phone
(paste the code or room link). `ListenService` is a foreground service (`mediaPlayback`) with a wake lock, Wi-Fi lock, audio
focus handling and a Pause / Leave notification, so sound continues with the screen off. `ListenClient` speaks the room protocol,
`OpusDecoder` uses the platform MediaCodec, and `:protocol`'s `SyncRenderer` places audio on the shared timeline using
`AudioTrack.getTimestamp()`. `gradle :protocol:test` runs `RendererTest` (the same scenarios the Swift `listener-check` passes).
Written but **not compiled** here. Ask users to disable battery optimisation if their phone kills the service.

## Building the APK

```bash
cd apps/android
echo "sdk.dir=$HOME/Library/Android/sdk" > local.properties
JAVA_HOME=$(/usr/libexec/java_home -v 17) gradle :app:assembleDebug   # or open this folder in Android Studio (JDK 17)
# -> app/build/outputs/apk/debug/app-debug.apk   (a copy is kept in dist/SyncWave-debug.apk)
JAVA_HOME=$(/usr/libexec/java_home -v 17) gradle :protocol:test     # RendererTest + VectorsTest
```
Use JDK 17: Android Studio's bundled JDK 25 is too new for Gradle 8.14 / Kotlin 2.0.
