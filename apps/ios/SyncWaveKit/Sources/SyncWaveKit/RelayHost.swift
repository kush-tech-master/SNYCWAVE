import Foundation

public enum RelayError: Error, CustomStringConvertible {
    case http(Int)
    case rejected(code: String, message: String)
    case timeout(String)
    case closed

    public var description: String {
        switch self {
        case .http(let s): return "relay returned HTTP \(s)"
        case .rejected(let c, let m): return "relay rejected the join: \(c) (\(m))"
        case .timeout(let w): return "timed out waiting for \(w)"
        case .closed: return "connection closed"
        }
    }
}

/// An admin (host) connection to a SyncWave relay: joins a room, keeps the clock in sync and ships audio packets.
/// Speaks exactly the protocol of apps/web/src/lib/room-client.ts.
public final class RelayHost: @unchecked Sendable {
    public struct CreatedRoom: Sendable { public let code: String; public let adminKey: String; public let delayMs: Int }

    private let base: URL
    private let code: String
    private let adminKey: String
    private let deviceId: String
    private let name: String
    private let session: URLSession
    private var task: URLSessionWebSocketTask?
    private let clock = ClockEstimator()
    private let lock = NSLock()
    private var joined = false
    private var closed = false
    private var pingTask: Task<Void, Never>?
    private var joinWaiter: CheckedContinuation<Void, Error>?
    public var onError: ((RelayError) -> Void)?

    public init(base: URL, code: String, adminKey: String, deviceId: String = UUID().uuidString, name: String = "iPhone") {
        self.base = base
        self.code = RoomCode.normalize(code)
        self.adminKey = adminKey
        self.deviceId = deviceId
        self.name = name
        self.session = URLSession(configuration: .ephemeral)
    }

    private static func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }

    /// Server time in ms (valid once `connect()` returned).
    public var serverNow: Double { clock.toServer(Self.nowMs()) }

    // ---------------------------------------------------------------- REST

    public static func createRoom(base: URL, pin: String? = nil, requireApproval: Bool = false) async throws -> CreatedRoom {
        var req = URLRequest(url: base.appendingPathComponent("api/rooms"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "content-type")
        var body: [String: Any] = [:]
        if let pin { body["pin"] = pin }
        if requireApproval { body["requireApproval"] = true }
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, res) = try await URLSession(configuration: .ephemeral).data(for: req)
        let status = (res as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200, let j = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let code = j["code"] as? String, let key = j["adminKey"] as? String else { throw RelayError.http(status) }
        return CreatedRoom(code: code, adminKey: key, delayMs: (j["delayMs"] as? Int) ?? 600)
    }

    // ---------------------------------------------------------------- socket

    /// Connects, joins as admin and waits for the first clock samples. Throws if the relay refuses.
    public func connect(timeout: TimeInterval = 10) async throws {
        var comps = URLComponents(url: base, resolvingAgainstBaseURL: false)!
        comps.scheme = comps.scheme == "https" ? "wss" : "ws"
        comps.path = "/ws"
        let t = session.webSocketTask(with: comps.url!)
        task = t
        t.resume()
        receiveLoop(t)
        try send(json: ["t": "join", "code": code, "deviceId": deviceId, "name": name, "role": "admin", "adminKey": adminKey])

        try await withThrowingTaskGroup(of: Void.self) { group in
            group.addTask { [self] in
                try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                    lock.lock()
                    if joined { lock.unlock(); c.resume(); return }
                    joinWaiter = c
                    lock.unlock()
                }
            }
            group.addTask {
                try await Task.sleep(nanoseconds: UInt64(timeout * 1e9))
                throw RelayError.timeout("join")
            }
            try await group.next()
            group.cancelAll()
        }
        startPinging()
        // quick burst so the offset is usable before the first packet is stamped
        let end = Date().addingTimeInterval(timeout)
        while !clock.ready {
            if Date() > end { throw RelayError.timeout("clock sync") }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
    }

    private func startPinging() {
        pingTask = Task { [weak self] in
            var n = 0
            while !Task.isCancelled, let self, !self.closed {
                try? self.send(json: ["t": "ping", "c": Self.nowMs()])
                n += 1
                try? await Task.sleep(nanoseconds: n < 10 ? 120_000_000 : 2_000_000_000)
            }
        }
    }

    private func receiveLoop(_ t: URLSessionWebSocketTask) {
        t.receive { [weak self] result in
            guard let self else { return }
            switch result {
            case .failure:
                self.fail(.closed)
            case .success(let msg):
                if case .string(let s) = msg { self.handle(text: s) }
                self.receiveLoop(t)
            }
        }
    }

    private func handle(text: String) {
        guard let j = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any], let type = j["t"] as? String else { return }
        switch type {
        case "joined":
            lock.lock()
            joined = true
            let w = joinWaiter
            joinWaiter = nil
            lock.unlock()
            w?.resume()
        case "pong":
            if let c = j["c"] as? Double, let s = j["s"] as? Double {
                clock.addSample(sent: c, serverTime: s, received: Self.nowMs())
            }
        case "error":
            fail(.rejected(code: j["code"] as? String ?? "unknown", message: j["message"] as? String ?? ""))
        case "closed", "kicked", "demoted":
            fail(.closed)
        default:
            break
        }
    }

    private func fail(_ e: RelayError) {
        lock.lock()
        let w = joinWaiter
        joinWaiter = nil
        let wasClosed = closed
        lock.unlock()
        if let w { w.resume(throwing: e) } else if !wasClosed { onError?(e) }
    }

    private func send(json: [String: Any]) throws {
        let data = try JSONSerialization.data(withJSONObject: json)
        task?.send(.string(String(decoding: data, as: UTF8.self))) { _ in }
    }

    // ---------------------------------------------------------------- streaming

    public func announce(active: Bool, streamId: UInt32) throws {
        try send(json: ["t": "stream", "active": active, "streamId": Int(streamId), "sampleRate": Wire.sampleRate, "channels": Wire.channels])
    }

    public func send(packet: Data) {
        task?.send(.data(packet)) { _ in }
    }

    public func close() {
        lock.lock()
        closed = true
        lock.unlock()
        pingTask?.cancel()
        task?.cancel(with: .goingAway, reason: nil)
    }
}
