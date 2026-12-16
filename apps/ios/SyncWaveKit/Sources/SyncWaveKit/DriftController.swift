import Foundation

/// Port of packages/shared/src/drift.ts: small errors are slewed with at most ±0.4% rate, sustained errors
/// over 40 ms jump straight to the ideal position.
public final class DriftController {
    public enum Action { case slew, jump }
    public struct Result { public let action: Action; public let rate: Double; public let errMs: Double }

    private var ema = 0.0
    private var hasEma = false
    private var bigCount = 0
    private let jumpMs: Double, maxRate: Double, deadZoneMs: Double, gainPerMs: Double, alpha: Double, bigNeeded: Int

    public init(jumpMs: Double = 40, maxRate: Double = 0.004, deadZoneMs: Double = 3, gainPerMs: Double = 0.0004, alpha: Double = 0.1, bigNeeded: Int = 3) {
        self.jumpMs = jumpMs; self.maxRate = maxRate; self.deadZoneMs = deadZoneMs
        self.gainPerMs = gainPerMs; self.alpha = alpha; self.bigNeeded = bigNeeded
    }

    public func update(_ errMs: Double) -> Result {
        if abs(errMs) > jumpMs {
            bigCount += 1
            if bigCount >= bigNeeded {
                reset()
                return Result(action: .jump, rate: 1, errMs: 0)
            }
        } else {
            bigCount = 0
        }
        let clamped = max(-jumpMs, min(jumpMs, errMs))
        ema = hasEma ? ema + alpha * (clamped - ema) : clamped
        hasEma = true
        if abs(ema) < deadZoneMs { return Result(action: .slew, rate: 1, errMs: ema) }
        let adj = max(-maxRate, min(maxRate, ema * gainPerMs))
        return Result(action: .slew, rate: 1 + adj, errMs: ema)
    }

    public func reset() { ema = 0; hasEma = false; bigCount = 0 }
}
