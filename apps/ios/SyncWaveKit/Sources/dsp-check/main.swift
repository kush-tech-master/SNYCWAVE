import AVFoundation
import Foundation
import SyncWaveKit

// Verifies the audio plumbing the iPhone broadcast extension depends on, without a device:
// 44.1 kHz int16 mono -> 48 kHz float stereo -> 20 ms frames -> Opus -> (decode in the web verifier elsewhere).
var failures = 0
func check(_ ok: Bool, _ what: String) {
    print("\(ok ? "PASS" : "FAIL")  \(what)")
    if !ok { failures += 1 }
}

func goertzel(_ x: [Float], _ f: Double, _ sr: Double) -> Double {
    let k = 2 * Double.pi * f / sr
    var s1 = 0.0, s2 = 0.0
    for v in x {
        let s = Double(v) + 2 * cos(k) * s1 - s2
        s2 = s1
        s1 = s
    }
    return (s1 * s1 + s2 * s2 - 2 * cos(k) * s1 * s2).squareRoot() / Double(x.count)
}

// 1 s of 1 kHz at 44.1 kHz, int16 mono, delivered in odd-sized chunks like a real capture callback
let srcFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 44_100, channels: 1, interleaved: true)!
let total = 44_100
let resampler = PCMResampler()
let acc = FrameAccumulator()
var produced = 0
var pos = 0
while pos < total {
    let n = min(1117, total - pos)
    let buf = AVAudioPCMBuffer(pcmFormat: srcFormat, frameCapacity: AVAudioFrameCount(n))!
    buf.frameLength = AVAudioFrameCount(n)
    let p = buf.int16ChannelData![0]
    for i in 0..<n { p[i] = Int16(sin(2 * .pi * 1000 * Double(pos + i) / 44_100) * 0.5 * 32767) }
    if let (l, r) = resampler.convert(buf) {
        produced += l.count
        check(l.count == r.count, "channels stay the same length")
        acc.push(left: l, right: r)
    }
    pos += n
}
check(abs(produced - 48_000) < 600, "1 s of 44.1 kHz becomes ≈48000 samples at 48 kHz (got \(produced))")

var frames: [([Float], [Float])] = []
while let f = acc.nextFrame() { frames.append(f) }
check(frames.allSatisfy { $0.0.count == Wire.frameSamples && $0.1.count == Wire.frameSamples }, "every frame is exactly 960 samples per channel")
check(frames.count >= 45, "≈50 frames from 1 s of audio (got \(frames.count))")
check(acc.buffered < Wire.frameSamples, "less than one frame is left buffered")

let mid = frames[20].0
check(goertzel(mid, 1000, 48_000) > 8 * goertzel(mid, 1300, 48_000), "tone is still 1 kHz after resampling")
let r = frames[20].1
check(zip(mid, r).allSatisfy { abs($0 - $1) < 1e-5 }, "mono source is duplicated to both channels")

// Opus: every frame encodes to a plausible packet size
if let enc = try? OpusFrameEncoder() {
    var packets = 0
    var bytes = 0
    for f in frames {
        for p in try enc.encode(left: f.0, right: f.1) {
            packets += 1
            bytes += p.count
        }
    }
    check(packets >= frames.count - 2, "Opus yields ≈1 packet per frame (\(packets)/\(frames.count))")
    let kbps = Double(bytes) * 8 / (Double(packets) * 0.02) / 1000
    check(kbps > 10 && kbps < 200, "bitrate is sane (\(Int(kbps)) kbps)")
} else {
    check(false, "system Opus encoder unavailable")
}

print(failures == 0 ? "\nAll checks passed" : "\n\(failures) FAILED")
exit(failures == 0 ? 0 : 1)
