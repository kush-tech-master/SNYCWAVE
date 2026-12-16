import {
  CHANNELS,
  CaptureClock,
  FRAME_MS,
  FRAME_SAMPLES,
  OPUS_BITRATE,
  PACKET_TYPE_OPUS,
  SAMPLE_RATE,
  encodeAudioPacket,
} from '@syncwave/shared';
import { CaptureTimeQueue } from './time-queue';

export type SourceKind = 'display' | 'tone' | 'file' | 'input';

export interface StreamerStats {
  kbps: number;
  packetsPerSec: number;
  realignments: number;
  sentFrames: number;
}

export interface StreamerHandlers {
  /** Current server time (ms). */
  serverNow: () => number;
  /** Encoded packet ready for the relay. */
  onPacket: (pkt: Uint8Array) => void;
  /** Raw PCM for the host laptop's own synced playback. */
  onPcm: (captureMs: number, channels: Float32Array[], sampleRate: number) => void;
  /** The share was stopped from outside (browser "Stop sharing" bar, tab closed). */
  onEnded: () => void;
  onStats: (s: StreamerStats) => void;
}

export class NoAudioError extends Error {
  constructor() {
    super('no-audio-track');
  }
}

function buildToneBuffer(ctx: AudioContext): AudioBuffer {
  // 4-second loop: a click-like beep every second (first beat higher) – used for sync measurement
  const sr = ctx.sampleRate;
  const buf = ctx.createBuffer(2, sr * 4, sr);
  for (let beat = 0; beat < 4; beat++) {
    const freq = beat === 0 ? 1500 : 1000;
    const len = Math.round(sr * 0.06);
    for (let i = 0; i < len; i++) {
      const env = Math.min(1, i / (sr * 0.003)) * Math.min(1, (len - i) / (sr * 0.01));
      const v = Math.sin((2 * Math.PI * freq * i) / sr) * 0.6 * env;
      const idx = beat * sr + i;
      buf.getChannelData(0)[idx] = v;
      buf.getChannelData(1)[idx] = v;
    }
  }
  return buf;
}

export class AdminStreamer {
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private encoder: AudioEncoder | null = null;
  private media: MediaStream | null = null;
  private clock = new CaptureClock();
  private times = new CaptureTimeQueue();
  private frameIndex = 0;
  private sequence = 0;
  private streamId = 0;
  private statTimer: ReturnType<typeof setInterval> | null = null;
  private bytes = 0;
  private packets = 0;
  private running = false;
  videoTrack: MediaStreamTrack | null = null;

  constructor(private readonly h: StreamerHandlers) {}

  get active(): boolean {
    return this.running;
  }
  get id(): number {
    return this.streamId;
  }

  /** `element` is required for kind 'file': its sound goes into the stream, not to this device's speaker. */
  async start(kind: SourceKind, element?: HTMLMediaElement, deviceId?: string): Promise<number> {
    if (this.running) this.stop();
    const ctx = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
    this.ctx = ctx;
    await ctx.resume();
    await ctx.audioWorklet.addModule('/worklets/capture-processor.js');

    let source: AudioNode;
    if (kind === 'display') {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 30 },
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          // the host laptop is itself a synced speaker; mute the tab's own un-delayed sound
          suppressLocalAudioPlayback: true,
          channelCount: 2,
        } as MediaTrackConstraints,
        systemAudio: 'include',
        selfBrowserSurface: 'exclude',
        surfaceSwitching: 'include',
      } as DisplayMediaStreamOptions);
      if (stream.getAudioTracks().length === 0) {
        stream.getTracks().forEach((t) => t.stop());
        await ctx.close();
        this.ctx = null;
        throw new NoAudioError();
      }
      this.media = stream;
      this.videoTrack = stream.getVideoTracks()[0] ?? null;
      const audioTrack = stream.getAudioTracks()[0]!;
      audioTrack.addEventListener('ended', () => this.ended());
      this.videoTrack?.addEventListener('ended', () => this.ended());
      source = ctx.createMediaStreamSource(new MediaStream([audioTrack]));
    } else if (kind === 'input') {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 2,
        },
      });
      const track = stream.getAudioTracks()[0];
      if (!track) {
        stream.getTracks().forEach((t) => t.stop());
        await ctx.close();
        this.ctx = null;
        throw new NoAudioError();
      }
      this.media = stream;
      track.addEventListener('ended', () => this.ended());
      source = ctx.createMediaStreamSource(stream);
    } else if (kind === 'file') {
      if (!element) throw new Error('No file selected');
      source = ctx.createMediaElementSource(element);
      const capture = (element as HTMLMediaElement & { captureStream?: () => MediaStream }).captureStream?.();
      this.videoTrack = capture?.getVideoTracks()[0] ?? null;
    } else {
      const src = ctx.createBufferSource();
      src.buffer = buildToneBuffer(ctx);
      src.loop = true;
      src.start();
      source = src;
    }

    const node = new AudioWorkletNode(ctx, 'capture-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
      processorOptions: { frameSamples: FRAME_SAMPLES },
    });
    this.node = node;
    const sink = ctx.createGain();
    sink.gain.value = 0; // keeps the graph pulled without making sound
    source.connect(node).connect(sink).connect(ctx.destination);

    const encoder = new AudioEncoder({
      output: (chunk) => {
        const captureMs = this.times.take(chunk.timestamp);
        if (captureMs === undefined) return;
        const payload = new Uint8Array(chunk.byteLength);
        chunk.copyTo(payload);
        const pkt = encodeAudioPacket(
          {
            type: PACKET_TYPE_OPUS,
            streamId: this.streamId,
            sequence: this.sequence++,
            captureTime: captureMs,
            sampleRate: SAMPLE_RATE,
            channels: CHANNELS,
          },
          payload,
        );
        this.bytes += pkt.byteLength;
        this.packets++;
        this.h.onPacket(pkt);
      },
      error: (e) => {
        console.error('AudioEncoder error', e);
        this.ended();
      },
    });
    encoder.configure({
      codec: 'opus',
      sampleRate: SAMPLE_RATE,
      numberOfChannels: CHANNELS,
      bitrate: OPUS_BITRATE,
      opus: { frameDuration: FRAME_MS * 1000, application: 'audio', signal: 'music' },
    } as AudioEncoderConfig);
    this.encoder = encoder;

    this.streamId = (crypto.getRandomValues(new Uint32Array(1))[0] ?? 1) >>> 0;
    this.sequence = 0;
    this.frameIndex = 0;
    this.clock.reset();
    this.times.clear();
    this.running = true;

    node.port.onmessage = (e: MessageEvent<{ l: Float32Array; r: Float32Array }>) => {
      if (!this.running) return;
      const { l, r } = e.data;
      const captureMs = this.clock.next(this.h.serverNow());
      // 1) the host laptop plays its own stream on the shared timeline
      this.h.onPcm(captureMs, [l, r], SAMPLE_RATE);
      // 2) encode and ship
      if (this.encoder && this.encoder.encodeQueueSize < 10) {
        const planar = new Float32Array(FRAME_SAMPLES * 2);
        planar.set(l, 0);
        planar.set(r, FRAME_SAMPLES);
        const ts = this.frameIndex * FRAME_MS * 1000;
        this.times.push(ts, captureMs);
        const data = new AudioData({
          format: 'f32-planar',
          sampleRate: SAMPLE_RATE,
          numberOfFrames: FRAME_SAMPLES,
          numberOfChannels: 2,
          timestamp: ts,
          data: planar,
        });
        this.encoder.encode(data);
        data.close();
      }
      this.frameIndex++;
    };

    this.statTimer = setInterval(() => {
      this.h.onStats({
        kbps: Math.round((this.bytes * 8) / 1000),
        packetsPerSec: this.packets,
        realignments: this.clock.realignments,
        sentFrames: this.frameIndex,
      });
      this.bytes = 0;
      this.packets = 0;
    }, 1000);

    return this.streamId;
  }

  private ended(): void {
    if (!this.running) return;
    this.stop();
    this.h.onEnded();
  }

  stop(): void {
    this.running = false;
    if (this.statTimer) clearInterval(this.statTimer);
    this.statTimer = null;
    this.media?.getTracks().forEach((t) => t.stop());
    this.media = null;
    this.videoTrack = null;
    try {
      this.node?.disconnect();
    } catch {
      /* ignore */
    }
    this.node = null;
    if (this.encoder && this.encoder.state !== 'closed') this.encoder.close();
    this.encoder = null;
    if (this.ctx && this.ctx.state !== 'closed') void this.ctx.close();
    this.ctx = null;
    this.times.clear();
  }
}
