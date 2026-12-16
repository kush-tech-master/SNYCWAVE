import AVFoundation
import ReplayKit
import SyncWaveKit

/// ReplayKit Broadcast Upload Extension: receives the audio of every app on the iPhone (`.audioApp`),
/// encodes it to Opus and streams it to the SyncWave relay. Runs in its own process with a ~50 MB cap,
/// so it holds only the encoder, a resampler and one WebSocket.
///
/// NOT COMPILED OR RUN IN THIS REPOSITORY'S CI: it needs full Xcode and a physical iPhone. Everything it
/// calls (RelayHost, OpusFrameEncoder, PCMResampler, FrameAccumulator, CaptureClock) is verified by
/// `swift run vector-check / dsp-check / relay-smoke` in SyncWaveKit.
final class SampleHandler: RPBroadcastSampleHandler {
    private var host: RelayHost?
    private var encoder: OpusFrameEncoder?
    private let resampler = PCMResampler()
    private let accumulator = FrameAccumulator()
    private let clock = CaptureClock()
    private var captureTimes: [Double] = []
    private var sequence: UInt32 = 0
    private var streamId: UInt32 = 0
    private var ready = false
    private let queue = DispatchQueue(label: "syncwave.encode", qos: .userInteractive)

    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        guard let cfg = SharedConfig.load(), let base = URL(string: cfg.server) else {
            finishBroadcastWithError(NSError(domain: "SyncWave", code: 1, userInfo: [NSLocalizedDescriptionKey: "Open the SyncWave app and start a room first."]))
            return
        }
        do { encoder = try OpusFrameEncoder() } catch {
            finishBroadcastWithError(error)
            return
        }
        let h = RelayHost(base: base, code: cfg.code, adminKey: cfg.adminKey, name: cfg.deviceName)
        h.onError = { [weak self] e in self?.finishBroadcastWithError(NSError(domain: "SyncWave", code: 2, userInfo: [NSLocalizedDescriptionKey: "\(e)"])) }
        host = h
        Task {
            do {
                try await h.connect()
                streamId = UInt32.random(in: 1...UInt32.max)
                try h.announce(active: true, streamId: streamId)
                queue.async { self.ready = true }
            } catch {
                finishBroadcastWithError(NSError(domain: "SyncWave", code: 3, userInfo: [NSLocalizedDescriptionKey: "Could not reach the room: \(error)"]))
            }
        }
    }

    override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {
        guard sampleBufferType == .audioApp else { return } // app audio only (not the microphone)
        queue.async { [self] in
            guard ready, let host, let encoder,
                  let pcm = SampleBufferAudio.pcmBuffer(from: sampleBuffer),
                  let (l, r) = resampler.convert(pcm) else { return }
            accumulator.push(left: l, right: r)
            while let frame = accumulator.nextFrame() {
                captureTimes.append(clock.next(arrivalServerMs: host.serverNow))
                guard let packets = try? encoder.encode(left: frame.left, right: frame.right) else { continue }
                for p in packets {
                    let ts = captureTimes.isEmpty ? host.serverNow : captureTimes.removeFirst()
                    host.send(packet: Packet.encode(AudioPacketHeader(streamId: streamId, sequence: sequence, captureTime: ts), payload: p))
                    sequence &+= 1
                }
            }
        }
    }

    override func broadcastFinished() {
        try? host?.announce(active: false, streamId: streamId)
        host?.close()
    }
}
