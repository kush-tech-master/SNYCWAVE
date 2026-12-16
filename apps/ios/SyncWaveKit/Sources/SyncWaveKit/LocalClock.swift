import Foundation

/// Monotonic local clock in ms (mach absolute time). Its origin is arbitrary; ClockEstimator's offset absorbs it.
/// Audio callbacks report mHostTime in the same units, so output timestamps convert with `ms(fromHost:)`.
public enum LocalClock {
    private static let tb: mach_timebase_info_data_t = {
        var t = mach_timebase_info_data_t()
        mach_timebase_info(&t)
        return t
    }()

    public static func ms(fromHost host: UInt64) -> Double {
        Double(host) * Double(tb.numer) / Double(tb.denom) / 1_000_000
    }

    public static func nowMs() -> Double { ms(fromHost: mach_absolute_time()) }
}
