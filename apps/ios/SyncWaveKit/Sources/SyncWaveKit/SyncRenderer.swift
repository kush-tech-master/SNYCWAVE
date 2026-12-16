import Foundation

/// Plays timestamped PCM on the shared (server) timeline, the native counterpart of apps/web/src/lib/audio/player.ts.
///
/// Decoded chunks are kept in a timeline indexed by *capture time*. The audio callback asks for `frames` samples that
/// will be heard starting at server time `heardServerMs`; the renderer reads the timeline at
/// `heardServerMs - delayMs - offsetMs` with linear interpolation. A tiny rate change (≤ ±0.4 %) absorbs clock drift and
/// a jump handles anything larger, exactly like the web player. Holes in capture time (lost packets) become silence.
///
/// Thread-safe: `push` runs on the network thread, `render` on the audio thread.
public final class SyncRenderer: @unchecked Sendable {
    private struct Chunk {
        let startMs: Double
        let sampleRate: Double
        let l: [Float]
        let r: [Float]
        var frames: Int { l.count }
        var durMs: Double { Double(l.count) / sampleRate * 1000 }
        var endMs: Double { startMs + durMs }
    }

    public struct Stats: Sendable {
        public var playing = false
        public var syncErrMs = 0.0
        public var bufferMs = 0.0
        public var jumps = 0
        public var lateDropped = 0
        public var rate = 1.0
    }

    public enum Channel: String, Sendable { case stereo, left, right, mono }

    private let lock = NSLock()
    private var chunks: [Chunk] = []
    private var cursorMs: Double?
    private let drift = DriftController()
    private var accFrames = 0
    private var rate = 1.0
    private var lastErr = 0.0
    private var jumps = 0
    private var late = 0
    private var silentFrames = 1_000_000
    private var newestEndMs = 0.0
    private var chirp: (startMs: Double, samples: [Float], sampleRate: Double)?

    public var delayMs: Double { get { lock.withLock { _delay } } set { lock.withLock { if _delay != newValue { _delay = newValue; resyncLocked() } } } }
    public var offsetMs: Double { get { lock.withLock { _offset } } set { lock.withLock { if _offset != newValue { _offset = newValue; resyncLocked() } } } }
    public var channel: Channel { get { lock.withLock { _channel } } set { lock.withLock { _channel = newValue } } }
    private var _delay = 600.0
    private var _offset = 0.0
    private var _channel: Channel = .stereo

    public init() {}

    public func resync() { lock.withLock { resyncLocked() } }

    private func resyncLocked() {
        chunks.removeAll(keepingCapacity: true)
        cursorMs = nil
        drift.reset()
        accFrames = 0
        rate = 1
        lastErr = 0
        newestEndMs = 0
    }

    /// Adds a decoded chunk captured at `captureMs` (server clock).
    public func push(captureMs: Double, left: [Float], right: [Float], sampleRate: Double) {
        guard !left.isEmpty, left.count == right.count else { return }
        lock.withLock {
            let c = Chunk(startMs: captureMs, sampleRate: sampleRate, l: left, r: right)
            if let cur = cursorMs, c.endMs < cur { late += 1; return }
            // network order is normally monotonic; keep sorted anyway
            if let last = chunks.last, c.startMs < last.startMs {
                let i = chunks.firstIndex { $0.startMs > c.startMs } ?? chunks.count
                chunks.insert(c, at: i)
            } else {
                chunks.append(c)
            }
            newestEndMs = max(newestEndMs, c.endMs)
        }
    }

    /// Schedules the calibration chirp at an absolute server time (heard time). Ignores delay, offset and volume.
    public func scheduleChirp(atServerMs: Double, samples: [Float], sampleRate: Double) {
        lock.withLock { chirp = (atServerMs, samples, sampleRate) }
    }

    /// Fills `frames` samples (left/right) that will be heard starting at `heardServerMs`.
    /// Returns true when real audio (not silence) was produced.
    @discardableResult
    public func render(heardServerMs: Double, frames: Int, outRate: Double,
                       left: UnsafeMutablePointer<Float>, right: UnsafeMutablePointer<Float>) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        for i in 0..<frames { left[i] = 0; right[i] = 0 }
        var produced = false
        let frameMs = 1000 / outRate

        let ideal = heardServerMs - _delay - _offset
        if cursorMs == nil, !chunks.isEmpty { cursorMs = ideal }
        if var cursor = cursorMs {
            // drift control, evaluated once per ~20 ms of output like the web player does per chunk
            accFrames += frames
            if accFrames >= Int(outRate * 0.02) {
                accFrames = 0
                let verdict = drift.update(ideal - cursor)
                if verdict.action == .jump {
                    cursor = ideal
                    jumps += 1
                    lastErr = 0
                    rate = 1
                } else {
                    rate = verdict.rate
                    lastErr = verdict.errMs
                }
            }

            // drop what can no longer be heard
            while let first = chunks.first, first.endMs < cursor - 50 { chunks.removeFirst() }

            let step = frameMs * rate
            var ci = 0
            var pos = cursor
            let gain = _channel
            for i in 0..<frames {
                while ci < chunks.count, chunks[ci].endMs <= pos { ci += 1 }
                guard ci < chunks.count else { pos += step; continue }
                let c = chunks[ci]
                guard pos >= c.startMs else { pos += step; continue } // hole in capture time → silence
                let f = (pos - c.startMs) * c.sampleRate / 1000
                let i0 = min(Int(f), c.frames - 1)
                let frac = Float(f - Double(i0))
                var l0 = c.l[i0], r0 = c.r[i0]
                var l1 = l0, r1 = r0
                if i0 + 1 < c.frames {
                    l1 = c.l[i0 + 1]; r1 = c.r[i0 + 1]
                } else if ci + 1 < chunks.count, abs(chunks[ci + 1].startMs - c.endMs) < 1 {
                    l1 = chunks[ci + 1].l[0]; r1 = chunks[ci + 1].r[0]
                }
                l0 += (l1 - l0) * frac
                r0 += (r1 - r0) * frac
                switch gain {
                case .stereo: left[i] = l0; right[i] = r0
                case .left: left[i] = l0; right[i] = l0
                case .right: left[i] = r0; right[i] = r0
                case .mono: let m = (l0 + r0) * 0.5; left[i] = m; right[i] = m
                }
                pos += step
                produced = true
            }
            cursor = pos
            cursorMs = cursor
        }

        // calibration chirp mixes in at its absolute heard time
        if let ch = chirp {
            let relMs = ch.startMs - heardServerMs
            let first = Int((relMs / frameMs).rounded())
            let total = ch.samples.count
            let lastFrame = first + Int(Double(total) * outRate / ch.sampleRate)
            if lastFrame < 0 {
                chirp = nil
            } else if first < frames {
                for i in max(0, first)..<frames {
                    let k = Int(Double(i - first) * ch.sampleRate / outRate)
                    if k >= total { chirp = nil; break }
                    let v = ch.samples[k] * 0.9
                    left[i] += v; right[i] += v
                }
            }
        }

        silentFrames = produced ? 0 : silentFrames + frames
        return produced
    }

    public func stats(outRate: Double = 48000) -> Stats {
        lock.withLock {
            var s = Stats()
            s.playing = Double(silentFrames) / outRate < 0.5
            s.syncErrMs = lastErr
            s.jumps = jumps
            s.lateDropped = late
            s.rate = rate
            if let cur = cursorMs { s.bufferMs = max(0, newestEndMs - cur) }
            return s
        }
    }
}

extension NSLock {
    @inline(__always) func withLock<T>(_ body: () -> T) -> T {
        lock(); defer { unlock() }
        return body()
    }
}
