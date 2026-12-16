import Foundation
import SyncWaveKit

// Offline checks of the native listener core (no audio hardware needed):
//   swift run listener-check
var failures = 0
func check(_ ok: Bool, _ what: String) {
    print("\(ok ? "PASS" : "FAIL")  \(what)")
    if !ok { failures += 1 }
}

let sr = 48000.0
/// Signal defined on the capture timeline: s(t) = 0.6·sin(2π·500·t/1000) with t in ms.
func signal(_ tMs: Double) -> Float { Float(0.6 * sin(2 * .pi * 500 * tMs / 1000)) }

func chunk(at startMs: Double) -> ([Float], [Float]) {
    let l = (0..<960).map { signal(startMs + Double($0) * 1000 / sr) }
    return (l, l)
}

/// Pushes capture chunks from t0 for `seconds`, skipping chunk indexes in `skip`.
func feed(_ r: SyncRenderer, from t0: Double, seconds: Double, skip: Set<Int> = []) {
    for n in 0..<Int(seconds * 50) where !skip.contains(n) {
        let (l, rr) = chunk(at: t0 + Double(n) * 20)
        r.push(captureMs: t0 + Double(n) * 20, left: l, right: rr, sampleRate: sr)
    }
}

func renderRun(_ r: SyncRenderer, heardFrom: Double, ms: Double, speed: Double = 1) -> (out: [Float], heard: [Double]) {
    var out: [Float] = [], heard: [Double] = []
    var t = heardFrom
    let block = 480
    var l = [Float](repeating: 0, count: block), rr = [Float](repeating: 0, count: block)
    for _ in 0..<Int(ms / 10) {
        l.withUnsafeMutableBufferPointer { lp in rr.withUnsafeMutableBufferPointer { rp in
            r.render(heardServerMs: t, frames: block, outRate: sr, left: lp.baseAddress!, right: rp.baseAddress!)
        } }
        for i in 0..<block { out.append(l[i]); heard.append(t + Double(i) * 1000 / sr * speed) }
        t += 10 * speed
    }
    return (out, heard)
}

// 1) content lands exactly delay+offset after its capture time
do {
    let r = SyncRenderer()
    r.delayMs = 600
    r.offsetMs = 0
    feed(r, from: 10_000, seconds: 5)
    let (out, heard) = renderRun(r, heardFrom: 10_600, ms: 2000)
    var worst: Float = 0
    for i in 2000..<out.count { worst = max(worst, abs(out[i] - signal(heard[i] - 600))) }
    check(worst < 0.01, "steady playback reproduces the capture timeline (worst error \(worst))")
    check(r.stats().jumps == 0, "no jumps in steady playback")
}

// 2) per-device offset shifts playback
do {
    let r = SyncRenderer()
    r.delayMs = 600
    r.offsetMs = 25
    feed(r, from: 10_000, seconds: 5)
    let (out, heard) = renderRun(r, heardFrom: 10_625, ms: 1000)
    var worst: Float = 0
    for i in 2000..<out.count { worst = max(worst, abs(out[i] - signal(heard[i] - 625))) }
    check(worst < 0.01, "offset +25 ms delays the sound by 25 ms (worst error \(worst))")
}

// 3) lost packets become silence, neighbours stay intact
do {
    let r = SyncRenderer()
    feed(r, from: 10_000, seconds: 4, skip: [50, 51, 52]) // 3 chunks = 60 ms hole at capture 11000…11060
    let (out, heard) = renderRun(r, heardFrom: 10_600, ms: 2000)
    var holeMax: Float = 0, okAround = true
    for i in 0..<out.count {
        let cap = heard[i] - 600
        if cap > 11_002 && cap < 11_058 { holeMax = max(holeMax, abs(out[i])) }
        if (cap > 10_900 && cap < 10_995) || (cap > 11_070 && cap < 11_200), abs(out[i] - signal(cap)) > 0.02 { okAround = false }
    }
    check(holeMax < 0.001, "a 60 ms packet hole is silent (max \(holeMax))")
    check(okAround, "audio on both sides of the hole is untouched")
}

// 4) a device clock running 0.2 % fast is tracked by slewing, without jumps or audible error
do {
    let r = SyncRenderer()
    feed(r, from: 10_000, seconds: 40)
    let (_, _) = renderRun(r, heardFrom: 10_600, ms: 300)
    // heard time advances 0.2 % faster than the frames we render (device clock slower than server clock)
    let (_, _) = renderRun(r, heardFrom: 10_900, ms: 20_000, speed: 1.002)
    let s = r.stats()
    check(abs(s.syncErrMs) < 8, "0.2 % clock skew is absorbed (residual \(String(format: "%.2f", s.syncErrMs)) ms)")
    check(s.jumps == 0, "skew handled by rate nudges, not jumps (jumps \(s.jumps))")
    check(abs(s.rate - 1) <= 0.004 + 1e-9, "rate stays within ±0.4 % (\(s.rate))")
}

// 5) a 120 ms timeline step (e.g. Bluetooth route change) is fixed by one jump
do {
    let r = SyncRenderer()
    feed(r, from: 10_000, seconds: 20)
    _ = renderRun(r, heardFrom: 10_600, ms: 500)
    _ = renderRun(r, heardFrom: 11_220, ms: 1500) // heard clock jumped +120 ms
    let s = r.stats()
    check(s.jumps >= 1, "large error triggers a jump (jumps \(s.jumps))")
    let (out, heard) = renderRun(r, heardFrom: 12_720, ms: 500)
    var worst: Float = 0
    for i in 1000..<out.count { worst = max(worst, abs(out[i] - signal(heard[i] - 600))) }
    check(worst < 0.02, "playback is back on the timeline after the jump (worst \(worst))")
}

// 6) channel modes
do {
    let r = SyncRenderer()
    r.channel = .left
    let l = (0..<960).map { _ in Float(0.5) }, rr = (0..<960).map { _ in Float(-0.5) }
    for n in 0..<100 { r.push(captureMs: 10_000 + Double(n) * 20, left: l, right: rr, sampleRate: sr) }
    let (out, _) = renderRun(r, heardFrom: 10_600, ms: 200)
    check(out.dropFirst(100).allSatisfy { abs($0 - 0.5) < 1e-4 }, "left-only mode duplicates the left channel")
}

// 7) the calibration chirp is placed on its exact heard time
do {
    let r = SyncRenderer()
    let chirp = Chirp.make(sampleRate: sr)
    r.scheduleChirp(atServerMs: 5_025, samples: chirp, sampleRate: sr)
    let (out, heard) = renderRun(r, heardFrom: 5_000, ms: 300)
    let start = Int((5_025.0 - 5_000.0) * sr / 1000) // 1200
    var worst: Float = 0
    for k in 0..<chirp.count { worst = max(worst, abs(out[start + k] - chirp[k] * 0.9)) }
    check(worst < 1e-5 && out[start - 1] == 0, "chirp sits exactly at its scheduled server time (worst sample error \(worst))")
    check(chirp.count == 5760, "chirp is 120 ms at 48 kHz")
}

// 8) Opus: system codec round trip keeps the tone
do {
    do {
        let enc = try OpusFrameEncoder(), dec = try OpusFrameDecoder()
        var decoded: [Float] = []
        for n in 0..<50 {
            let l = (0..<960).map { Float(0.5 * sin(2 * .pi * 1000 * Double(n * 960 + $0) / sr)) }
            for p in try enc.encode(left: l, right: l) {
                if let d = dec.decode(p) { decoded += d.left }
            }
        }
        var crossings = 0
        let body = decoded.dropFirst(4800)
        var prev: Float = 0
        for v in body { if prev <= 0 && v > 0 { crossings += 1 }; prev = v }
        let hz = Double(crossings) / (Double(body.count) / sr)
        let rms = sqrt(body.reduce(0) { $0 + Double($1 * $1) } / Double(body.count))
        check(decoded.count >= 40 * 960, "decoder returned \(decoded.count) samples for 50 packets")
        check(abs(hz - 1000) < 30, "decoded tone is \(Int(hz)) Hz (expected 1000)")
        check(rms > 0.25 && rms < 0.45, "decoded level rms \(String(format: "%.3f", rms)) (expected ≈0.354)")
    } catch {
        check(false, "Opus round trip threw \(error)")
    }
}

// 9) join links
do {
    check(JoinLink.parse("k7m2q")?.code == "K7M2Q" && JoinLink.parse("k7m2q")?.server == nil, "bare code is normalised")
    check(JoinLink.parse("https://relay.example.com/room/k7m2q")?.server?.absoluteString == "https://relay.example.com", "https link yields relay origin")
    check(JoinLink.parse("http://192.168.1.20:3000/room/K7M2Q?x=1")?.server?.absoluteString == "http://192.168.1.20:3000", "LAN link keeps its port")
    check(JoinLink.parse("hello") == nil && JoinLink.parse("") == nil && JoinLink.parse("https://x.com/nothing") == nil, "garbage is rejected")
}

print(failures == 0 ? "\nALL LISTENER CHECKS PASSED" : "\n\(failures) CHECK(S) FAILED")
exit(failures == 0 ? 0 : 1)
