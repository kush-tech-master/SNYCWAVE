import AVFoundation
import Foundation

/// Plays a RoomListener's audio through AVAudioEngine. A source node pulls from SyncRenderer inside the audio
/// callback and tells it the exact server time at which each buffer will be *heard*:
///   heard = mach host time of the callback + output latency, converted with the clock estimator's offset.
/// On iOS the session uses the .playback category (with the `audio` background mode this keeps playing, and keeps the
/// network connection alive, with the screen locked or the app in the background).
public final class SyncPlayer: @unchecked Sendable {
    private let engine = AVAudioEngine()
    private var node: AVAudioSourceNode?
    private let listener: RoomListener
    private var latencyMs = 0.0
    private var targetGain: Float = 1
    private var gain: Float = 1
    private var latencyTimer: DispatchSourceTimer?
    private var observers: [NSObjectProtocol] = []
    public private(set) var running = false
    /// Local pause (lock-screen control): independent of the host's mute.
    public var localMuted = false { didSet { updateGain() } }
    private var hostMe = ListenerSelf()

    public init(listener: RoomListener) {
        self.listener = listener
        listener.onSelfChanged = { [weak self] me in self?.hostMe = me; self?.updateGain() }
    }

    public func start() throws {
        guard !running else { return }
        #if os(iOS)
        let s = AVAudioSession.sharedInstance()
        try s.setCategory(.playback, mode: .default, options: [])
        try s.setPreferredIOBufferDuration(0.02)
        try s.setActive(true)
        observers.append(NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] n in
            guard let self, let raw = n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  AVAudioSession.InterruptionType(rawValue: raw) == .ended else { return }
            // phone call / Siri finished: take the speaker back and re-anchor to the shared timeline
            try? AVAudioSession.sharedInstance().setActive(true)
            self.listener.renderer.resync()
            try? self.engine.start()
        })
        observers.append(NotificationCenter.default.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] _ in
            // e.g. Bluetooth speaker connected: its latency differs, so re-measure and re-anchor
            self?.refreshLatency()
            self?.listener.renderer.resync()
        })
        #endif
        observers.append(NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            guard let self, self.running else { return }
            self.refreshLatency()
            self.listener.renderer.resync()
            try? self.engine.start()
        })

        let fmt = AVAudioFormat(standardFormatWithSampleRate: Double(Wire.sampleRate), channels: 2)!
        let renderer = listener.renderer
        let outRate = Double(Wire.sampleRate)
        let node = AVAudioSourceNode(format: fmt) { [weak self] _, ts, frameCount, abl -> OSStatus in
            guard let self else { return noErr }
            let bufs = UnsafeMutableAudioBufferListPointer(abl)
            guard bufs.count >= 2, let lp = bufs[0].mData?.assumingMemoryBound(to: Float.self),
                  let rp = bufs[1].mData?.assumingMemoryBound(to: Float.self) else { return noErr }
            let n = Int(frameCount)
            let hostMs = LocalClock.ms(fromHost: ts.pointee.mHostTime)
            let heardServerMs = hostMs + self.latencyMs + self.listener.clockOffset
            renderer.render(heardServerMs: heardServerMs, frames: n, outRate: outRate, left: lp, right: rp)
            // click-free mute / volume: ramp towards the target over this buffer
            let g0 = self.gain, g1 = self.targetGain
            if g0 != 1 || g1 != 1 {
                for i in 0..<n {
                    let g = g0 + (g1 - g0) * Float(i + 1) / Float(n)
                    lp[i] *= g; rp[i] *= g
                }
            }
            self.gain = g1
            return noErr
        }
        self.node = node
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: fmt)
        engine.prepare()
        try engine.start()
        refreshLatency()
        let t = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
        t.schedule(deadline: .now() + 1, repeating: 1)
        t.setEventHandler { [weak self] in self?.refreshLatency() }
        t.resume()
        latencyTimer = t
        running = true
    }

    public func stop() {
        latencyTimer?.cancel(); latencyTimer = nil
        observers.forEach(NotificationCenter.default.removeObserver)
        observers.removeAll()
        engine.stop()
        if let node { engine.detach(node) }
        node = nil
        running = false
        #if os(iOS)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        #endif
    }

    private func updateGain() {
        targetGain = (hostMe.muted || localMuted) ? 0 : Float(max(0, min(1, hostMe.volume)))
    }

    private func refreshLatency() {
        var s = engine.outputNode.presentationLatency
        #if os(iOS)
        let a = AVAudioSession.sharedInstance()
        s = max(s, a.outputLatency) + a.ioBufferDuration
        #endif
        latencyMs = s * 1000
    }

    public var outputLatencyMs: Double { latencyMs }
}
