import AVFoundation
import CoreMedia
import Foundation

/// Collects arbitrary-length 48 kHz stereo float audio into the fixed 20 ms frames the protocol uses.
public final class FrameAccumulator {
    private var left: [Float] = []
    private var right: [Float] = []

    public init() {}

    public func push(left l: [Float], right r: [Float]) {
        left.append(contentsOf: l)
        right.append(contentsOf: r.isEmpty ? l : r)
    }

    /// Next complete frame, or nil until 960 samples are buffered.
    public func nextFrame() -> (left: [Float], right: [Float])? {
        guard left.count >= Wire.frameSamples else { return nil }
        let f = (Array(left.prefix(Wire.frameSamples)), Array(right.prefix(Wire.frameSamples)))
        left.removeFirst(Wire.frameSamples)
        right.removeFirst(Wire.frameSamples)
        return f
    }

    public var buffered: Int { left.count }
    public func reset() { left.removeAll(); right.removeAll() }
}

/// Converts whatever the system hands us (44.1/48 kHz, int16 or float, mono or stereo) to 48 kHz stereo float.
public final class PCMResampler {
    private var converter: AVAudioConverter?
    private var sourceFormat: AVAudioFormat?
    private let target = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(Wire.sampleRate), channels: 2, interleaved: false)!

    public init() {}

    public func convert(_ buffer: AVAudioPCMBuffer) -> (left: [Float], right: [Float])? {
        if sourceFormat != buffer.format {
            sourceFormat = buffer.format
            converter = AVAudioConverter(from: buffer.format, to: target)
        }
        guard let converter else { return nil }
        let ratio = target.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64
        guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return nil }
        var supplied = false
        var error: NSError?
        let status = converter.convert(to: out, error: &error) { _, outStatus in
            if supplied {
                outStatus.pointee = .noDataNow
                return nil
            }
            supplied = true
            outStatus.pointee = .haveData
            return buffer
        }
        guard status != .error, out.frameLength > 0, let data = out.floatChannelData else { return nil }
        let n = Int(out.frameLength)
        return (Array(UnsafeBufferPointer(start: data[0], count: n)), Array(UnsafeBufferPointer(start: data[1], count: n)))
    }
}

public enum SampleBufferAudio {
    /// Copies a CMSampleBuffer of PCM audio (what ReplayKit's `.audioApp` delivers) into an AVAudioPCMBuffer.
    public static func pcmBuffer(from sampleBuffer: CMSampleBuffer) -> AVAudioPCMBuffer? {
        guard let desc = CMSampleBufferGetFormatDescription(sampleBuffer),
              let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(desc) else { return nil }
        var streamDesc = asbd.pointee
        guard let format = AVAudioFormat(streamDescription: &streamDesc) else { return nil }
        let frames = AVAudioFrameCount(CMSampleBufferGetNumSamples(sampleBuffer))
        guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames) else { return nil }
        buffer.frameLength = frames
        let status = CMSampleBufferCopyPCMDataIntoAudioBufferList(sampleBuffer, at: 0, frameCount: Int32(frames), into: buffer.mutableAudioBufferList)
        return status == noErr ? buffer : nil
    }
}
