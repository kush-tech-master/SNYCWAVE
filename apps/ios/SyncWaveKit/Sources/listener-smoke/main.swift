import Foundation
import SyncWaveKit

// Joins a room as a listener and "plays" it into memory in real time (no audio device), then reports what it heard.
//   swift run listener-smoke <relay-url> <room-code> [seconds] [pin]
// Prints one JSON line. Used by verify-swift-listener.mjs and the Playwright test that hosts from the browser.

setvbuf(stdout, nil, _IOLBF, 0)
let args = CommandLine.arguments
guard args.count >= 3, let base = URL(string: args[1]) else {
    print("usage: listener-smoke <relay-url> <room-code> [seconds] [pin]")
    exit(2)
}
let code = args[2]
let seconds = args.count > 3 ? Double(args[3]) ?? 6 : 6
let pin = args.count > 4 ? args[4] : nil

let listener = RoomListener(base: base, code: code, pin: pin, deviceId: "swift-listener-\(UInt32.random(in: 1...UInt32.max))", name: "Swift listener")
listener.start()

func fail(_ msg: String) -> Never {
    print("{\"ok\":false,\"error\":\"\(msg)\"}")
    exit(1)
}

var waited = 0.0
while !(listener.snapshot.joined && listener.snapshot.clockReady) {
    if let f = listener.snapshot.fatal { fail(f) }
    try await Task.sleep(nanoseconds: 50_000_000)
    waited += 0.05
    if waited > 15 { fail("did not join within 15 s") }
}
print("{\"joined\":true}")

// virtual output device: 10 ms blocks, heard time advances with the frames and is paced by the wall clock
let block = 480, sr = 48000.0
var l = [Float](repeating: 0, count: block), r = [Float](repeating: 0, count: block)
var heard = listener.serverNow + 20
let t0 = Date()
var mono: [Float] = []
var played = 0
let blocks = Int(seconds * 100)
for n in 0..<blocks {
    let due = t0.addingTimeInterval(Double(n) * 0.01)
    let wait = due.timeIntervalSinceNow
    if wait > 0 { try await Task.sleep(nanoseconds: UInt64(wait * 1e9)) }
    let ok = l.withUnsafeMutableBufferPointer { lp in r.withUnsafeMutableBufferPointer { rp in
        listener.renderer.render(heardServerMs: heard, frames: block, outRate: sr, left: lp.baseAddress!, right: rp.baseAddress!)
    } }
    if ok { played += 1 }
    mono += l
    heard += 10
    // keep following the (possibly refined) clock like a real device does through its host timestamps
    heard = max(heard, listener.serverNow + 20 - 5)
}
listener.stop()

func dominantHz(_ x: ArraySlice<Float>) -> Double {
    var c = 0, prev: Float = 0
    for v in x { if prev <= 0 && v > 0 { c += 1 }; prev = v }
    return Double(c) / (Double(x.count) / sr)
}
var windows: [Int: Int] = [:]
var i = 0
var rmsSum = 0.0, rmsN = 0
while i + 4800 <= mono.count {
    let w = mono[i..<(i + 4800)]
    let rms = sqrt(w.reduce(0) { $0 + Double($1 * $1) } / 4800)
    if rms > 0.05 {
        let hz = Int((dominantHz(w) / 10).rounded()) * 10
        windows[hz, default: 0] += 1
        rmsSum += rms; rmsN += 1
    }
    i += 4800
}
let s = listener.snapshot
let json: [String: Any] = [
    "ok": true,
    "blocks": blocks,
    "blocksWithAudio": played,
    "loudWindows": rmsN,
    "meanRms": rmsN > 0 ? rmsSum / Double(rmsN) : 0,
    "frequencies": windows.map { ["hz": $0.key, "windows": $0.value] },
    "rttMs": s.rttMs,
    "jumps": listener.renderer.stats().jumps,
    "lateDropped": listener.renderer.stats().lateDropped,
]
print(String(decoding: try JSONSerialization.data(withJSONObject: json), as: UTF8.self))
