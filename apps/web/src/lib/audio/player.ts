import { DriftController, type ChannelMode, type PlayState } from '@syncwave/shared';

const MIN_LEAD_S = 0.004;

export interface PlayerStats {
  state: PlayState;
  syncErrMs: number;
  bufferMs: number;
  jumps: number;
  lateDropped: number;
  rate: number;
}

interface Scheduled {
  src: AudioBufferSourceNode;
  start: number;
  end: number;
}

/**
 * Plays timestamped PCM chunks on the shared (server) timeline.
 *
 * A chunk captured at server time T is heard at T + roomDelay + deviceOffset.
 * That moment is mapped onto the AudioContext timeline with getOutputTimestamp()
 * (which includes the output device latency), chunks are scheduled back-to-back
 * for gapless playback, and any difference between the back-to-back position and
 * the ideal position is corrected with a tiny playbackRate change or, if large,
 * a jump.
 */
export class SyncPlayer {
  ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private chirpGain: GainNode | null = null;
  private nextStart = 0;
  private scheduled: Scheduled[] = [];
  private drift = new DriftController();
  private lastPacketAt = 0;
  /** capture time (server ms) at which the previous chunk ended */
  private lastCaptureEnd: number | null = null;
  private streamActive = false;

  delayMs = 600;
  offsetMs = 0;
  channel: ChannelMode = 'stereo';
  private volume = 1;
  private muted = false;

  private jumps = 0;
  private late = 0;
  private lastErr = 0;
  private lastRate = 1;

  constructor(private readonly getServerOffset: () => number) {}

  get started(): boolean {
    return !!this.ctx && this.ctx.state !== 'closed';
  }

  /** Must be called from a user gesture (autoplay policy). */
  async start(): Promise<void> {
    if (!this.ctx) {
      try {
        this.ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'playback' });
      } catch {
        this.ctx = new AudioContext({ latencyHint: 'playback' });
      }
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
      this.chirpGain = this.ctx.createGain();
      this.chirpGain.gain.value = 0.9;
      this.chirpGain.connect(this.ctx.destination);
      this.applyGain(true);
      this.ctx.onstatechange = () => {
        /* iOS can suspend after interruptions; resume() is retried on the next tap / packet */
      };
    }
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  async resumeIfNeeded(): Promise<void> {
    if (this.ctx && this.ctx.state !== 'running' && this.ctx.state !== 'closed') {
      await this.ctx.resume().catch(() => undefined);
    }
  }

  setStreamActive(active: boolean): void {
    if (this.streamActive !== active) {
      this.streamActive = active;
      this.resync();
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyGain(false);
    if (muted) this.resync();
  }

  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    this.applyGain(false);
  }

  setDelay(ms: number): void {
    if (ms !== this.delayMs) {
      this.delayMs = ms;
      this.resync();
    }
  }

  setOffset(ms: number): void {
    if (ms !== this.offsetMs) {
      this.offsetMs = ms;
      this.resync();
    }
  }

  setChannel(c: ChannelMode): void {
    this.channel = c;
  }

  private applyGain(immediate: boolean): void {
    if (!this.ctx || !this.master) return;
    const target = this.muted ? 0 : this.volume;
    const now = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    if (immediate) this.master.gain.setValueAtTime(target, now);
    else this.master.gain.setTargetAtTime(target, now, 0.015); // ~50 ms fade, no clicks
  }

  /** Drop everything queued and re-anchor to the ideal position on the next chunk. */
  resync(): void {
    for (const s of this.scheduled) {
      try {
        s.src.stop();
      } catch {
        /* not started */
      }
    }
    this.scheduled = [];
    this.nextStart = 0;
    this.drift.reset();
    this.lastErr = 0;
    this.lastRate = 1;
    this.lastCaptureEnd = null;
  }

  /** Server timeline (ms) → AudioContext timeline (s) at which that moment is *heard*. */
  serverToCtx(serverMs: number): number {
    const ctx = this.ctx!;
    const clientWall = serverMs - this.getServerOffset();
    const perfMs = clientWall - performance.timeOrigin;
    const ts = ctx.getOutputTimestamp();
    if (ts.performanceTime && ts.performanceTime > 0 && ts.contextTime !== undefined) {
      return ts.contextTime + (perfMs - ts.performanceTime) / 1000;
    }
    // Safari/Firefox fallback: approximate the output latency
    const latency = (ctx.outputLatency || 0) + (ctx.baseLatency || 0);
    return ctx.currentTime + (perfMs - performance.now()) / 1000 - latency;
  }

  pushPcm(captureServerMs: number, channels: Float32Array[], sampleRate: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || this.muted) return;
    if (ctx.state !== 'running') {
      void ctx.resume().catch(() => undefined);
      return;
    }
    const frames = channels[0]?.length ?? 0;
    if (!frames) return;
    this.lastPacketAt = performance.now();

    const now = ctx.currentTime;
    const ideal = this.serverToCtx(captureServerMs + this.delayMs + this.offsetMs);
    if (this.nextStart === 0) {
      if (ideal < now + MIN_LEAD_S) {
        this.late++;
        return;
      }
      this.nextStart = ideal;
    }

    // A hole in capture time (lost / dropped packets, or a re-aligned capture clock) must become
    // silence on the timeline, not look like clock drift that the ±0.4% slew would chase forever.
    const chunkMs = (frames / sampleRate) * 1000;
    if (this.lastCaptureEnd !== null) {
      const gapMs = captureServerMs - this.lastCaptureEnd;
      if (gapMs > 0.5 && gapMs < 500) this.nextStart += gapMs / 1000;
    }
    this.lastCaptureEnd = captureServerMs + chunkMs;

    const errMs = (this.nextStart - ideal) * 1000; // + : we are later than ideal
    const verdict = this.drift.update(errMs);
    let rate = 1;
    if (verdict.action === 'jump') {
      if (ideal < now + MIN_LEAD_S) {
        this.late++; // can't reach the ideal position: network is slower than the delay buffer
        return;
      }
      // stop anything that would overlap the new position
      this.scheduled = this.scheduled.filter((s) => {
        if (s.end > ideal) {
          try {
            s.src.stop();
          } catch {
            /* ignore */
          }
          return false;
        }
        return true;
      });
      this.nextStart = ideal;
      this.jumps++;
      this.lastErr = 0;
    } else {
      rate = verdict.rate;
      this.lastErr = verdict.errMs;
    }
    this.lastRate = rate;

    if (this.nextStart < now + MIN_LEAD_S) {
      // we underran: the contiguous slot is already in the past
      if (ideal < now + MIN_LEAD_S) {
        this.late++;
        return;
      }
      this.nextStart = ideal;
      this.drift.reset();
    }

    const buf = ctx.createBuffer(2, frames, sampleRate);
    const L = buf.getChannelData(0);
    const R = buf.getChannelData(1);
    const a = channels[0]!;
    const b = channels[1] ?? a;
    switch (this.channel) {
      case 'left':
        L.set(a);
        R.set(a);
        break;
      case 'right':
        L.set(b);
        R.set(b);
        break;
      case 'mono':
        for (let i = 0; i < frames; i++) L[i] = R[i] = (a[i]! + b[i]!) * 0.5;
        break;
      default:
        L.set(a);
        R.set(b);
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    src.connect(this.master);
    // Snap to the sample grid so back-to-back chunks join exactly (no clicks at chunk edges).
    const sr = ctx.sampleRate;
    const start = Math.round(this.nextStart * sr) / sr;
    const end = start + buf.duration / rate;
    const entry: Scheduled = { src, start, end };
    src.onended = () => {
      const i = this.scheduled.indexOf(entry);
      if (i >= 0) this.scheduled.splice(i, 1);
      src.disconnect();
    };
    src.start(start);
    this.scheduled.push(entry);
    this.nextStart = end;
  }

  /** Calibration chirp: scheduled on the server timeline, ignores mute/volume/offset. */
  playChirpAt(serverMs: number, chirp: Float32Array, sampleRate: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.chirpGain) return;
    const buf = ctx.createBuffer(1, chirp.length, sampleRate);
    buf.getChannelData(0).set(chirp);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.chirpGain);
    const when = Math.max(this.serverToCtx(serverMs), ctx.currentTime + MIN_LEAD_S);
    src.start(when);
  }

  stats(): PlayerStats {
    const ctx = this.ctx;
    let state: PlayState = 'idle';
    if (ctx && ctx.state === 'running' && this.streamActive && !this.muted) {
      state = performance.now() - this.lastPacketAt < 500 ? 'playing' : 'buffering';
    }
    return {
      state,
      syncErrMs: this.lastErr,
      bufferMs: ctx && this.nextStart ? Math.max(0, (this.nextStart - ctx.currentTime) * 1000) : 0,
      jumps: this.jumps,
      lateDropped: this.late,
      rate: this.lastRate,
    };
  }

  async close(): Promise<void> {
    this.resync();
    const ctx = this.ctx;
    this.ctx = null;
    this.master = null;
    if (ctx && ctx.state !== 'closed') await ctx.close().catch(() => undefined);
  }
}
