import AVFoundation
import Foundation

public enum OpusError: Error { case unavailable, encodeFailed(String) }

/// Encodes 20 ms stereo frames (960 samples per channel @ 48 kHz) to raw Opus packets, the format the web
/// listeners decode with WebCodecs. Uses the system Opus codec (AVAudioConverter), so no libopus is bundled.
public final class OpusFrameEncoder {
    private let converter: AVAudioConverter
    private let input: AVAudioPCMBuffer
    private let output: AVAudioCompressedBuffer

    public init(bitrate: Int = Wire.opusBitrate) throws {
        guard let inFmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(Wire.sampleRate), channels: AVAudioChannelCount(Wire.channels), interleaved: false) else {
            throw OpusError.unavailable
        }
        var asbd = AudioStreamBasicDescription(
            mSampleRate: Double(Wire.sampleRate), mFormatID: kAudioFormatOpus, mFormatFlags: 0,
            mBytesPerPacket: 0, mFramesPerPacket: UInt32(Wire.frameSamples), mBytesPerFrame: 0,
            mChannelsPerFrame: UInt32(Wire.channels), mBitsPerChannel: 0, mReserved: 0)
        guard let outFmt = AVAudioFormat(streamDescription: &asbd), let conv = AVAudioConverter(from: inFmt, to: outFmt) else {
            throw OpusError.unavailable
        }
        conv.bitRate = bitrate
        converter = conv
        guard let pcm = AVAudioPCMBuffer(pcmFormat: inFmt, frameCapacity: AVAudioFrameCount(Wire.frameSamples)) else { throw OpusError.unavailable }
        input = pcm
        output = AVAudioCompressedBuffer(format: outFmt, packetCapacity: 8, maximumPacketSize: max(conv.maximumOutputPacketSize, 1500))
    }

    /// Encodes exactly one frame. Returns the packets the codec finished (usually one; none while it primes).
    public func encode(left: [Float], right: [Float]) throws -> [Data] {
        precondition(left.count == Wire.frameSamples && right.count == Wire.frameSamples, "frames are 960 samples")
        input.frameLength = AVAudioFrameCount(Wire.frameSamples)
        left.withUnsafeBufferPointer { input.floatChannelData![0].update(from: $0.baseAddress!, count: Wire.frameSamples) }
        right.withUnsafeBufferPointer { input.floatChannelData![1].update(from: $0.baseAddress!, count: Wire.frameSamples) }

        output.packetCount = 0
        output.byteLength = 0
        var supplied = false
        var error: NSError?
        let status = converter.convert(to: output, error: &error) { _, outStatus in
            if supplied {
                outStatus.pointee = .noDataNow
                return nil
            }
            supplied = true
            outStatus.pointee = .haveData
            return self.input
        }
        if status == .error { throw OpusError.encodeFailed(error?.localizedDescription ?? "unknown") }

        var packets: [Data] = []
        if let descs = output.packetDescriptions {
            for i in 0..<Int(output.packetCount) {
                let d = descs[i]
                let bytes = output.data.advanced(by: Int(d.mStartOffset)).assumingMemoryBound(to: UInt8.self)
                packets.append(Data(bytes: bytes, count: Int(d.mDataByteSize)))
            }
        }
        return packets
    }
}
