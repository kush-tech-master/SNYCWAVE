import Foundation

public struct ListenerRoom: Equatable, Sendable {
    public var code = ""
    public var delayMs = 600.0
    public var streamActive = false
    public var streamId: UInt32 = 0
    public var adminOnline = false
}

public struct ListenerSelf: Equatable, Sendable {
    public var muted = false
    public var volume = 1.0
    public var offsetMs = 0.0
    public var channel = "stereo"
}

public struct ListenerSnapshot: Equatable, Sendable {
    public enum Conn: String, Sendable { case connecting, open, reconnecting, ended }
    public var conn: Conn = .connecting
    public var joined = false
    public var pending = false
    /// Non-nil once the room can't be used (wrong PIN, kicked, ended…). `fatalCode` is the relay's error code.
    public var fatal: String?
    public var fatalCode: String?
    public var room = ListenerRoom()
    public var me = ListenerSelf()
    public var rttMs = 0.0
    public var clockReady = false
    public var playing = false
    public var syncErrMs = 0.0
    public var bufferMs = 0.0
    public var lastError: String?
}

public struct RoomInfo: Sendable {
    public let code: String
    public let hasPin: Bool
    public let requireApproval: Bool
    public let adminOnline: Bool
    public let streaming: Bool
}

private let fatalCodes: Set<String> = ["not_found", "bad_pin", "bad_key", "room_full", "kicked", "rate_limited"]

/// A listener (device) connection to a SyncWave relay. Speaks the protocol of apps/web/src/lib/room-client.ts:
/// join → clock sync → Opus packets → SyncRenderer, plus reports, remote config (mute / volume / offset / channel),
/// calibration beeps and automatic reconnect. Works for rooms hosted from the web, Android, iPhone or the desktop app.
public final class RoomListener: @unchecked Sendable {
    public let renderer: SyncRenderer
    public let clock = ClockEstimator()
    /// Called on an arbitrary queue whenever the snapshot changes.
    public var onChange: ((ListenerSnapshot) -> Void)?
    /// Called when the relay changes mute / volume (the player applies them).
    public var onSelfChanged: ((ListenerSelf) -> Void)?

    private let base: URL
    private let code: String
    private let pin: String?
    private let deviceId: String
    private let name: String
    private let session = URLSession(configuration: .ephemeral)
    private let lock = NSLock()
    private var task: URLSessionWebSocketTask?
    private var snap = ListenerSnapshot()
    private var decoder: OpusFrameDecoder?
    private var decoderKey = ""
    private var attempt = 0
    private var ended = false
    private var wsURL: URL
    private var pingTimer: DispatchSourceTimer?
    private var reportTimer: DispatchSourceTimer?
    private var pingsSent = 0
    private var generation = 0
    private let chirp = Chirp.make(sampleRate: Double(Wire.sampleRate))
    private static let offsetKey = "sw.offsetMs"

    public init(base: URL, code: String, pin: String? = nil, deviceId: String, name: String, renderer: SyncRenderer = SyncRenderer()) {
        self.base = base
        self.code = RoomCode.normalize(code)
        self.pin = (pin?.isEmpty ?? true) ? nil : pin
        self.deviceId = deviceId
        self.name = name
        self.renderer = renderer
        var c = URLComponents(url: base, resolvingAgainstBaseURL: false)!
        c.scheme = c.scheme == "https" ? "wss" : "ws"
        c.path = "/ws"
        self.wsURL = c.url!
        snap.room.code = self.code
    }

    public var snapshot: ListenerSnapshot { lock.withLock { snap } }
    public var serverNow: Double { LocalClock.nowMs() + clockOffset }
    /// Server time at which a sample leaving the device at `localMs` is heard (output latency is added by the player).
    public var clockOffset: Double { lock.withLock { offsetCache } }
    private var offsetCache = 0.0
    private var rttCache = 0.0

    // ------------------------------------------------------------------ REST

    public static func info(base: URL, code: String) async throws -> RoomInfo {
        let c = RoomCode.normalize(code)
        let (data, res) = try await URLSession(configuration: .ephemeral).data(from: base.appendingPathComponent("api/rooms/\(c)"))
        let status = (res as? HTTPURLResponse)?.statusCode ?? 0
        if status == 404 { throw RelayError.rejected(code: "not_found", message: "No room with that code.") }
        guard status == 200, let j = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw RelayError.http(status) }
        return RoomInfo(code: c, hasPin: j["hasPin"] as? Bool ?? false, requireApproval: j["requireApproval"] as? Bool ?? false,
                        adminOnline: j["adminOnline"] as? Bool ?? false, streaming: j["streaming"] as? Bool ?? false)
    }

    // ------------------------------------------------------------- lifecycle

    public func start() {
        lock.withLock { ended = false }
        connect()
        let rt = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
        rt.schedule(deadline: .now() + 1, repeating: 1)
        rt.setEventHandler { [weak self] in self?.tick() }
        rt.resume()
        reportTimer = rt
    }

    public func stop() {
        lock.withLock { ended = true; generation += 1 }
        pingTimer?.cancel(); pingTimer = nil
        reportTimer?.cancel(); reportTimer = nil
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
        renderer.resync()
        update { $0.conn = .ended; $0.joined = false; $0.playing = false }
    }

    /// Per-device timing nudge (ms). Persisted so it survives rooms and launches, like the web app.
    public func setOffset(_ ms: Double) {
        let v = max(-1000, min(1000, ms.rounded()))
        renderer.offsetMs = v
        update { $0.me.offsetMs = v }
        UserDefaults.standard.set(v, forKey: Self.offsetKey)
        send(["t": "setSelf", "offsetMs": v])
        onSelfChanged?(snapshot.me)
    }

    // ---------------------------------------------------------------- socket

    private func connect() {
        let gen = lock.withLock { () -> Int in generation += 1; return generation }
        update { $0.conn = self.attempt == 0 ? .connecting : .reconnecting }
        let t = session.webSocketTask(with: wsURL)
        task = t
        t.resume()
        var join: [String: Any] = ["t": "join", "code": code, "deviceId": deviceId, "name": name, "role": "listener"]
        if let pin { join["pin"] = pin }
        send(join)
        pingsSent = 0
        startPings(gen)
        receive(t, gen)
    }

    private func receive(_ t: URLSessionWebSocketTask, _ gen: Int) {
        t.receive { [weak self] result in
            guard let self, self.lock.withLock({ self.generation == gen && !self.ended }) else { return }
            switch result {
            case .failure:
                self.socketClosed()
            case .success(let msg):
                switch msg {
                case .string(let s): self.handle(text: s)
                case .data(let d): self.handle(audio: d)
                @unknown default: break
                }
                self.receive(t, gen)
            }
        }
    }

    private func socketClosed() {
        pingTimer?.cancel(); pingTimer = nil
        update { $0.joined = false }
        let (done, fatal) = lock.withLock { (ended, snap.fatal != nil) }
        if done || fatal { return }
        let delay = min(8.0, 0.5 * pow(2, Double(attempt))) + Double.random(in: 0...0.3)
        attempt += 1
        update { $0.conn = .reconnecting }
        DispatchQueue.global().asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self, !self.lock.withLock({ self.ended }) else { return }
            self.connect()
        }
    }

    private func startPings(_ gen: Int) {
        pingTimer?.cancel()
        let t = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
        t.schedule(deadline: .now(), repeating: .milliseconds(120))
        t.setEventHandler { [weak self] in
            guard let self, self.lock.withLock({ self.generation == gen }) else { return }
            self.send(["t": "ping", "c": LocalClock.nowMs()])
            self.pingsSent += 1
            if self.pingsSent == SyncConst.initialPings {
                t.schedule(deadline: .now() + 2, repeating: 2)
            }
        }
        t.resume()
        pingTimer = t
    }

    private func send(_ json: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: json) else { return }
        task?.send(.string(String(decoding: data, as: UTF8.self))) { _ in }
    }

    // ---------------------------------------------------------------- inbound

    private func handle(text: String) {
        guard let j = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any], let type = j["t"] as? String else { return }
        switch type {
        case "pong":
            if let c = j["c"] as? Double, let s = j["s"] as? Double {
                // ClockEstimator is not thread-safe and the audio thread reads the offset: publish plain copies under the lock
                let (ready, rtt) = lock.withLock { () -> (Bool, Double) in
                    clock.addSample(sent: c, serverTime: s, received: LocalClock.nowMs())
                    offsetCache = clock.offset
                    rttCache = clock.rtt
                    return (clock.ready, clock.rtt)
                }
                update { $0.clockReady = ready; $0.rttMs = rtt.rounded() }
            }
        case "joined":
            attempt = 0
            let you = j["you"] as? [String: Any] ?? [:]
            var me = parseSelf(you)
            let room = parseRoom(j["room"] as? [String: Any] ?? [:])
            // the speaker's latency belongs to this device: reuse the last nudge unless the host set one
            let saved = UserDefaults.standard.double(forKey: Self.offsetKey)
            if saved != 0, me.offsetMs == 0 {
                me.offsetMs = saved
                send(["t": "setSelf", "offsetMs": saved])
            }
            applyRoom(room)
            apply(me)
            update { $0.joined = true; $0.pending = false; $0.conn = .open; $0.room = room; $0.me = me; $0.lastError = nil }
        case "pending":
            update { $0.pending = true; $0.joined = false }
        case "room":
            let prev = snapshot.room
            let room = parseRoom(j["room"] as? [String: Any] ?? [:])
            applyRoom(room)
            if prev.streamId != room.streamId || prev.streamActive != room.streamActive { resetDecoder() }
            update { $0.room = room }
        case "config":
            let me = parseSelf(j["config"] as? [String: Any] ?? [:])
            apply(me)
            update { $0.me = me }
        case "kicked":
            fatal("kicked", "The host removed this device from the room.")
        case "closed":
            let reason = j["reason"] as? String ?? ""
            fatal("closed", reason == "ended" ? "The host ended the room." : reason == "admin_left" ? "The host left and did not come back, so the room was closed." : "The room was idle and has been closed.")
        case "error":
            let c = j["code"] as? String ?? "unknown"
            let m = j["message"] as? String ?? "Error"
            if c == "wrong_node", let n = j["nodeUrl"] as? String, let u = URL(string: n) {
                var comps = URLComponents(url: u, resolvingAgainstBaseURL: false)!
                comps.scheme = comps.scheme == "https" ? "wss" : "ws"
                if !comps.path.hasSuffix("/ws") { comps.path = (comps.path as NSString).appendingPathComponent("ws") }
                if let nu = comps.url { wsURL = nu }
                return
            }
            update { $0.lastError = m }
            if fatalCodes.contains(c) { fatal(c, m) }
        case "beep":
            if let at = j["playAt"] as? Double { renderer.scheduleChirp(atServerMs: at, samples: chirp, sampleRate: Double(Wire.sampleRate)) }
        default:
            break
        }
    }

    private func fatal(_ code: String, _ message: String) {
        update { $0.fatal = message; $0.fatalCode = code; $0.conn = .ended; $0.joined = false; $0.playing = false }
        renderer.resync()
        task?.cancel(with: .goingAway, reason: nil)
    }

    private func parseSelf(_ j: [String: Any]) -> ListenerSelf {
        var s = ListenerSelf()
        s.muted = j["muted"] as? Bool ?? false
        s.volume = (j["volume"] as? Double) ?? 1
        s.offsetMs = (j["offsetMs"] as? Double) ?? 0
        s.channel = j["channel"] as? String ?? "stereo"
        return s
    }

    private func parseRoom(_ j: [String: Any]) -> ListenerRoom {
        var r = ListenerRoom()
        r.code = j["code"] as? String ?? code
        r.delayMs = (j["delayMs"] as? Double) ?? 600
        let st = j["stream"] as? [String: Any] ?? [:]
        r.streamActive = st["active"] as? Bool ?? false
        r.streamId = UInt32(truncatingIfNeeded: (st["streamId"] as? Int) ?? 0)
        r.adminOnline = j["adminOnline"] as? Bool ?? false
        return r
    }

    private func applyRoom(_ r: ListenerRoom) { renderer.delayMs = r.delayMs }

    private func apply(_ me: ListenerSelf) {
        renderer.offsetMs = me.offsetMs
        renderer.channel = SyncRenderer.Channel(rawValue: me.channel) ?? .stereo
        onSelfChanged?(me)
    }

    private func resetDecoder() {
        decoder = nil
        decoderKey = ""
        renderer.resync()
    }

    private func handle(audio data: Data) {
        guard !snap.me.muted, let (h, payload) = Packet.decode(data) else { return }
        let key = "\(h.streamId):\(h.sampleRate):\(h.channels)"
        if key != decoderKey || decoder == nil {
            decoderKey = key
            decoder = try? OpusFrameDecoder(sampleRate: Int(h.sampleRate), channels: Int(h.channels))
            renderer.resync()
        }
        guard let pcm = decoder?.decode(payload) else { resetDecoder(); return }
        renderer.push(captureMs: h.captureTime, left: pcm.left, right: pcm.right, sampleRate: Double(h.sampleRate))
    }

    // ------------------------------------------------------------------ stats

    private func tick() {
        let s = renderer.stats()
        let (joined, rtt) = lock.withLock { (snap.joined, rttCache) }
        update { $0.playing = s.playing; $0.syncErrMs = s.syncErrMs; $0.bufferMs = s.bufferMs }
        if joined {
            send(["t": "report", "state": s.playing ? "playing" : (snapshot.room.streamActive ? "buffering" : "idle"),
                  "rttMs": rtt.rounded(), "syncErrMs": (s.syncErrMs * 10).rounded() / 10])
        }
    }

    private func update(_ change: (inout ListenerSnapshot) -> Void) {
        let copy = lock.withLock { () -> ListenerSnapshot in change(&snap); return snap }
        onChange?(copy)
    }
}

enum SyncConst { static let initialPings = 10 }
