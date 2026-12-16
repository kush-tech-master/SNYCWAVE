import Foundation

/// NTP-style estimator, identical to packages/shared/src/clock.ts.
/// offset = serverTime - (sent + received) / 2 ; median of the lowest-RTT samples.
public final class ClockEstimator {
    private struct Sample { let rtt: Double; let offset: Double }
    private var samples: [Sample] = []
    private let maxSamples: Int
    private let best: Int

    public init(maxSamples: Int = 30, best: Int = 5) {
        self.maxSamples = maxSamples
        self.best = best
    }

    public func addSample(sent: Double, serverTime: Double, received: Double) {
        let rtt = received - sent
        guard rtt.isFinite, rtt >= 0, serverTime.isFinite else { return }
        samples.append(Sample(rtt: rtt, offset: serverTime - (sent + received) / 2))
        if samples.count > maxSamples { samples.removeFirst() }
    }

    public var ready: Bool { samples.count >= 3 }

    private var bestSamples: [Sample] { Array(samples.sorted { $0.rtt < $1.rtt }.prefix(best)) }

    /// server - client, in ms.
    public var offset: Double {
        guard !samples.isEmpty else { return 0 }
        let o = bestSamples.map(\.offset).sorted()
        let mid = o.count / 2
        return o.count % 2 == 1 ? o[mid] : (o[mid - 1] + o[mid]) / 2
    }

    public var rtt: Double {
        guard !samples.isEmpty else { return 0 }
        let r = bestSamples.map(\.rtt).sorted()
        return r[r.count / 2]
    }

    public func toServer(_ clientMs: Double) -> Double { clientMs + offset }
    public func reset() { samples = [] }
}
