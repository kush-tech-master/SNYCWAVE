import Foundation

/// Binary audio packet (big-endian), identical to packages/shared/src/packet.ts:
///  u8 type | u32 streamId | u32 sequence | f64 captureTime (server ms) | u32 sampleRate | u8 channels | opus payload
public enum Wire {
    public static let packetTypeOpus: UInt8 = 1
    public static let headerBytes = 22
    public static let maxOpusPayloadBytes = 2000
    public static let sampleRate = 48_000
    public static let channels = 2
    public static let frameMs = 20
    public static let frameSamples = 960
    public static let opusBitrate = 128_000
}

public struct AudioPacketHeader: Equatable {
    public var type: UInt8
    public var streamId: UInt32
    public var sequence: UInt32
    public var captureTime: Double
    public var sampleRate: UInt32
    public var channels: UInt8

    public init(type: UInt8 = Wire.packetTypeOpus, streamId: UInt32, sequence: UInt32, captureTime: Double,
                sampleRate: UInt32 = UInt32(Wire.sampleRate), channels: UInt8 = UInt8(Wire.channels)) {
        self.type = type
        self.streamId = streamId
        self.sequence = sequence
        self.captureTime = captureTime
        self.sampleRate = sampleRate
        self.channels = channels
    }
}

public enum Packet {
    public static func encode(_ h: AudioPacketHeader, payload: Data) -> Data {
        var out = Data(capacity: Wire.headerBytes + payload.count)
        out.append(h.type)
        out.appendBE(h.streamId)
        out.appendBE(h.sequence)
        out.appendBE(h.captureTime.bitPattern)
        out.appendBE(h.sampleRate)
        out.append(h.channels)
        out.append(payload)
        return out
    }

    /// Validates exactly like the relay does; nil means the relay would drop it.
    public static func decode(_ data: Data) -> (header: AudioPacketHeader, payload: Data)? {
        let b = [UInt8](data)
        guard b.count > Wire.headerBytes, b.count - Wire.headerBytes <= Wire.maxOpusPayloadBytes else { return nil }
        let h = AudioPacketHeader(
            type: b[0],
            streamId: UInt32.fromBE(b, 1),
            sequence: UInt32.fromBE(b, 5),
            captureTime: Double(bitPattern: UInt64.fromBE(b, 9)),
            sampleRate: UInt32.fromBE(b, 17),
            channels: b[21]
        )
        guard h.type == Wire.packetTypeOpus, h.captureTime.isFinite,
              (1...2).contains(h.channels), (8000...96000).contains(h.sampleRate) else { return nil }
        return (h, Data(b[Wire.headerBytes...]))
    }
}

extension Data {
    mutating func appendBE<T: FixedWidthInteger>(_ v: T) {
        var be = v.bigEndian
        Swift.withUnsafeBytes(of: &be) { append(contentsOf: $0) }
    }
}

extension FixedWidthInteger {
    static func fromBE(_ b: [UInt8], _ at: Int) -> Self {
        var v: Self = 0
        for i in 0..<(Self.bitWidth / 8) { v = (v << 8) | Self(truncatingIfNeeded: b[at + i]) }
        return v
    }
}
