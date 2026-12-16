import Foundation

public enum Chirp {
    /// Hann-windowed linear chirp, identical to makeChirp() in packages/shared/src/dsp.ts (the calibration signal).
    public static func make(sampleRate: Double, f0: Double = 1500, f1: Double = 7000, ms: Double = 120) -> [Float] {
        let n = Int((sampleRate * ms / 1000).rounded())
        let T = Double(n) / sampleRate
        let k = (f1 - f0) / T
        return (0..<n).map { i in
            let t = Double(i) / sampleRate
            let w = 0.5 - 0.5 * cos(2 * .pi * Double(i) / Double(n - 1))
            return Float(sin(2 * .pi * (f0 * t + 0.5 * k * t * t)) * w)
        }
    }
}
