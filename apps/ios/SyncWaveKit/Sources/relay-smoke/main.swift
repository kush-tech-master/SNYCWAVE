import Foundation
import SyncWaveKit

// Streams a synthetic tone (a 1 kHz beep every second, 880 Hz between) to a relay as a real host would.
//   swift run relay-smoke http://127.0.0.1:4000 [seconds]
// Prints one JSON line {"code": ..., "streamId": ..., "packets": N} once streaming starts so a verifier can join.

setvbuf(stdout, nil, _IOLBF, 0)
let args = CommandLine.arguments
guard args.count >= 2, let base = URL(string: args[1]) else {
    print("usage: relay-smoke <relay-url> [seconds]")
    exit(2)
}
let seconds = args.count > 2 ? Double(args[2]) ?? 4 : 4

do {
    let room = try await RelayHost.createRoom(base: base)
    let host = RelayHost(base: base, code: room.code, adminKey: room.adminKey, name: "Swift host")
    try await host.connect()
    let encoder = try OpusFrameEncoder()
    let clock = CaptureClock()
    let streamId = UInt32.random(in: 1...UInt32.max)
    try host.announce(active: true, streamId: streamId)

    print("{\"code\":\"\(room.code)\",\"streamId\":\(streamId),\"seconds\":\(seconds)}")
    // give the verifier a moment to join before audio starts
    try await Task.sleep(nanoseconds: 2_500_000_000)

    var sequence: UInt32 = 0
    var captureQueue: [Double] = []
    var sent = 0
    let frames = Int(seconds * 1000) / Wire.frameMs
    let start = Date()
    for n in 0..<frames {
        // wait for this frame's real-time slot, as a live capture would deliver it
        let due = start.addingTimeInterval(Double(n + 1) * Double(Wire.frameMs) / 1000)
        let wait = due.timeIntervalSinceNow
        if wait > 0 { try await Task.sleep(nanoseconds: UInt64(wait * 1e9)) }
        let captureMs = clock.next(arrivalServerMs: host.serverNow)
        captureQueue.append(captureMs)

        var l = [Float](repeating: 0, count: Wire.frameSamples)
        for i in 0..<Wire.frameSamples {
            let t = Double(n * Wire.frameSamples + i) / Double(Wire.sampleRate)
            let f = (t.truncatingRemainder(dividingBy: 1.0) < 0.1) ? 1000.0 : 880.0
            l[i] = Float(sin(2 * .pi * f * t) * 0.5)
        }
        for p in try encoder.encode(left: l, right: l) {
            let ts = captureQueue.isEmpty ? captureMs : captureQueue.removeFirst()
            host.send(packet: Packet.encode(AudioPacketHeader(streamId: streamId, sequence: sequence, captureTime: ts), payload: p))
            sequence += 1
            sent += 1
        }
    }
    try await Task.sleep(nanoseconds: 500_000_000)
    try host.announce(active: false, streamId: streamId)
    try await Task.sleep(nanoseconds: 300_000_000)
    host.close()
    print("{\"done\":true,\"packets\":\(sent)}")
} catch {
    print("relay-smoke failed: \(error)")
    exit(1)
}
