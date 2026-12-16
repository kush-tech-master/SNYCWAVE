import Foundation
import MediaPlayer
#if canImport(UIKit)
import UIKit
#endif

/// Everything the "Listen" screen needs: look the room up, join it, play it, and keep playing in the background
/// (audio session + Now Playing / lock-screen controls). SwiftUI observes `snapshot`.
@MainActor
public final class ListenSession: ObservableObject {
    @Published public private(set) var snapshot = ListenerSnapshot()
    @Published public private(set) var info: RoomInfo?
    @Published public private(set) var active = false
    @Published public private(set) var busy = false
    @Published public private(set) var errorText = ""
    @Published public private(set) var localMuted = false
    @Published public private(set) var latencyMs = 0.0

    private var listener: RoomListener?
    private var player: SyncPlayer?
    private var commandTokens: [Any] = []

    public init() {}

    public static var deviceId: String {
        let k = "sw.deviceId"
        if let v = UserDefaults.standard.string(forKey: k) { return v }
        let v = UUID().uuidString
        UserDefaults.standard.set(v, forKey: k)
        return v
    }

    public static var defaultName: String {
        #if canImport(UIKit)
        return String(UIDevice.current.name.prefix(32))
        #else
        return String((Host.current().localizedName ?? "Mac").prefix(32))
        #endif
    }

    /// Looks the room up (to learn whether it needs a PIN) and joins it. `input` may be a code or a full room link.
    public func join(server: String, input: String, pin: String, name: String) async {
        errorText = ""
        guard !active, !busy else { return }
        busy = true
        defer { busy = false }
        let parsed = JoinLink.parse(input)
        guard let parsed else { errorText = "Enter the 5-character room code (or paste the room link)."; return }
        // A pasted web link may point at the page (…:3000, or a site whose relay lives elsewhere): try the link's origin,
        // then the same host on the relay's default port 4000, then the relay address typed in the app.
        var candidates: [URL] = []
        // an https link is the public website (the relay is the app's built-in address); only a LAN http link is a relay itself
        if let link = parsed.server, link.scheme == "http" {
            candidates.append(link)
            if var c = URLComponents(url: link, resolvingAgainstBaseURL: false), c.port != 4000 {
                c.port = 4000
                if let u = c.url { candidates.append(u) }
            }
        }
        if let typed = URL(string: server.trimmingCharacters(in: .whitespaces)), typed.host != nil { candidates.append(typed) }
        guard !candidates.isEmpty else {
            errorText = "Enter the relay address, e.g. https://syncwave.example.com"
            return
        }
        do {
            var found: (URL, RoomInfo)?
            var notFound = false
            for c in candidates {
                do { found = (c, try await RoomListener.info(base: c, code: parsed.code)); break }
                catch RelayError.rejected(let code, _) where code == "not_found" { notFound = true }
                catch { continue }
            }
            guard let (base, room) = found else {
                errorText = notFound ? "No room with that code. Check the code and the relay address." : "Could not reach the relay. Check the address and your connection."
                return
            }
            info = room
            if room.hasPin && pin.isEmpty { errorText = "This room is protected. Enter its PIN."; return }
            let l = RoomListener(base: base, code: parsed.code, pin: pin, deviceId: Self.deviceId, name: name.isEmpty ? Self.defaultName : name)
            let p = SyncPlayer(listener: l)
            l.onChange = { [weak self] s in Task { @MainActor in self?.apply(s) } }
            try p.start()
            l.start()
            listener = l
            player = p
            active = true
            UserDefaults.standard.set(base.absoluteString, forKey: "sw.server")
            setupNowPlaying(code: parsed.code)
        } catch let e as RelayError {
            errorText = e.description
        } catch {
            errorText = "Could not reach the relay: \(error.localizedDescription)"
        }
    }

    public func leave() {
        listener?.stop()
        player?.stop()
        listener = nil
        player = nil
        active = false
        snapshot = ListenerSnapshot()
        teardownNowPlaying()
    }

    public func setOffset(_ ms: Double) { listener?.setOffset(ms) }

    public func setLocalMuted(_ m: Bool) {
        localMuted = m
        player?.localMuted = m
    }

    private func apply(_ s: ListenerSnapshot) {
        snapshot = s
        latencyMs = player?.outputLatencyMs ?? 0
        if let f = s.fatal, active {
            errorText = f
            leave()
        }
    }

    // ---------------------------------------------------- background / lock screen

    private func setupNowPlaying(code: String) {
        let center = MPRemoteCommandCenter.shared()
        center.pauseCommand.isEnabled = true
        center.playCommand.isEnabled = true
        center.stopCommand.isEnabled = true
        commandTokens = [
            center.pauseCommand.addTarget { [weak self] _ in Task { @MainActor in self?.setLocalMuted(true); self?.refreshNowPlaying() }; return .success },
            center.playCommand.addTarget { [weak self] _ in Task { @MainActor in self?.setLocalMuted(false); self?.refreshNowPlaying() }; return .success },
            center.stopCommand.addTarget { [weak self] _ in Task { @MainActor in self?.leave() }; return .success },
        ]
        nowPlayingCode = code
        refreshNowPlaying()
    }

    private var nowPlayingCode = ""

    private func refreshNowPlaying() {
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [
            MPMediaItemPropertyTitle: "SyncWave · room \(nowPlayingCode)",
            MPMediaItemPropertyArtist: "Playing in sync",
            MPNowPlayingInfoPropertyIsLiveStream: true,
            MPNowPlayingInfoPropertyPlaybackRate: localMuted ? 0.0 : 1.0,
        ]
    }

    private func teardownNowPlaying() {
        let center = MPRemoteCommandCenter.shared()
        center.pauseCommand.removeTarget(nil)
        center.playCommand.removeTarget(nil)
        center.stopCommand.removeTarget(nil)
        commandTokens = []
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }
}
