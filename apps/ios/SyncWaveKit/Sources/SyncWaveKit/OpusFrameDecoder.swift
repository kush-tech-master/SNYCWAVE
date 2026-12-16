import AVFoundation
import Foundation

/// Decodes raw Opus packets (as produced by the web and native hosts) to planar float PCM with the system codec.
public final class OpusFrameDecoder {
    public let sampleRate: Double
    public let channels: Int
    private let converter: AVAudioConverter
    private let input: AVAudioCompressedBuffer
    private let output: AVAudioPCMBuffer
    private let maxFrames: AVAudioFrameCount = 5760 // 120 ms, the longest Opus packet

    public init(sampleRate: Int = Wire.sampleRate, channels: Int = Wire.channels) throws {
        self.sampleRate = Double(sampleRate)
        self.channels = channels
        var asbd = AudioStreamBasicDescription(
            mSampleRate: Double(sampleRate), mFormatID: kAudioFormatOpus, mFormatFlags: 0,
            mBytesPerPacket: 0, mFramesPerPacket: UInt32(Wire.frameSamples), mBytesPerFrame: 0,
            mChannelsPerFrame: UInt32(channels), mBitsPerChannel: 0, mReserved: 0)
        guard let inFmt = AVAudioFormat(streamDescription: &asbd),
              let outFmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(sampleRate), channels: AVAudioChannelCount(channels), interleaved: false),
              let conv = AVAudioConverter(from: inFmt, to: outFmt),
              let pcm = AVAudioPCMBuffer(pcmFormat: outFmt, frameCapacity: maxFrames) else { throw OpusError.unavailable }
        converter = conv
        output = pcm
        input = AVAudioCompressedBuffer(format: inFmt, packetCapacity: 1, maximumPacketSize: Wire.maxOpusPayloadBytes)
    }

    /// Decodes one packet. Returns planar [left, right] (mono is duplicated).
    public func decode(_ payload: Data) -> (left: [Float], right: [Float])? {
        guard !payload.isEmpty, payload.count <= Wire.maxOpusPayloadBytes else { return nil }
        payload.withUnsafeBytes { input.data.copyMemory(from: $0.baseAddress!, byteCount: payload.count) }
        input.byteLength = UInt32(payload.count)
        input.packetCount = 1
        input.packetDescriptions![0] = AudioStreamPacketDescription(mStartOffset: 0, mVariableFramesInPacket: 0, mDataByteSize: UInt32(payload.count))

        output.frameLength = 0
        var supplied = false
        var error: NSError?
        let status = converter.convert(to: output, error: &error) { _, outStatus in
            if supplied { outStatus.pointee = .noDataNow; return nil }
            supplied = true
            outStatus.pointee = .haveData
            return self.input
        }
        guard status != .error, output.frameLength > 0, let data = output.floatChannelData else { return nil }
        let n = Int(output.frameLength)
        let l = Array(UnsafeBufferPointer(start: data[0], count: n))
        let r = channels > 1 ? Array(UnsafeBufferPointer(start: data[1], count: n)) : l
        return (l, r)
    }

    public func reset() { converter.reset() }
}
