import Foundation

/// Assigns server-clock capture timestamps to fixed-size frames from a running frame count (immune to
/// scheduling jitter) and re-anchors only on real drift. Identical to packages/shared/src/capture-clock.ts.
public final class CaptureClock {
    private var anchor: Double?
    private var count = 0
    private var lags: [Double] = []
    private var checked = false
    public private(set) var realignments = 0

    private let frameMs: Double
    private let thresholdMs: Double
    private let windowFrames: Int
    private let firstWindowFrames: Int

    public init(frameMs: Double = 20, thresholdMs: Double = 15, windowFrames: Int = 100, firstWindowFrames: Int = 25) {
        self.frameMs = frameMs
        self.thresholdMs = thresholdMs
        self.windowFrames = windowFrames
        self.firstWindowFrames = firstWindowFrames
    }

    /// - Parameter arrivalServerMs: server-clock time when the just-completed frame was delivered.
    /// - Returns: the frame's capture start time.
    public func next(arrivalServerMs: Double) -> Double {
        if anchor == nil {
            anchor = arrivalServerMs - frameMs
            count = 0
        }
        let expected = anchor! + Double(count) * frameMs
        lags.append(arrivalServerMs - frameMs - expected)
        if lags.count >= (checked ? windowFrames : firstWindowFrames) {
            checked = true
            let minLag = lags.min()!
            lags.removeAll()
            if abs(minLag) > thresholdMs {
                anchor! += minLag
                realignments += 1
            }
        }
        let ts = anchor! + Double(count) * frameMs
        count += 1
        return ts
    }

    public func reset() {
        anchor = nil
        count = 0
        lags = []
        checked = false
    }
}
