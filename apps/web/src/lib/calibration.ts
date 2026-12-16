import { CaptureClock, FRAME_SAMPLES, SAMPLE_RATE, findChirp, makeChirp, type DeviceInfo } from '@syncwave/shared';
import type { RoomClient } from './room-client';

export interface CalibrationResult {
  deviceId: string;
  name: string;
  /** Extra latency vs the host laptop, ms. */
  latencyMs: number | null;
  /** Offset applied to the device, ms. */
  offsetMs: number | null;
  status: 'ok' | 'not-heard' | 'skipped';
  confidence: number;
}

export interface CalibrationProgress {
  step: string;
  done: number;
  total: number;
  results: CalibrationResult[];
}

interface MicFrame {
  t: number;
  data: Float32Array;
}

/**
 * Microphone calibration, run from the host laptop.
 *
 * Every device plays a short chirp at an agreed server-clock instant; the host's
 * microphone records when each chirp actually arrives. Constant microphone
 * latency cancels because every device (including the laptop itself, which is
 * the reference) is measured through the same mic. The difference is the extra
 * latency (Bluetooth, slow DACs…) that the device's timing offset must cancel.
 */
export class Calibrator {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private frames: MicFrame[] = [];
  private clock = new CaptureClock();
  private chirp = makeChirp(SAMPLE_RATE);
  private cancelled = false;

  constructor(private readonly client: RoomClient) {}

  cancel(): void {
    this.cancelled = true;
  }

  private async openMic(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
    this.ctx = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
    await this.ctx.resume();
    await this.ctx.audioWorklet.addModule('/worklets/capture-processor.js');
    const src = this.ctx.createMediaStreamSource(this.stream);
    const node = new AudioWorkletNode(this.ctx, 'capture-processor', {
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
      processorOptions: { frameSamples: FRAME_SAMPLES },
    });
    node.port.onmessage = (e: MessageEvent<{ l: Float32Array }>) => {
      const t = this.clock.next(this.client.serverNow);
      this.frames.push({ t, data: e.data.l });
      if (this.frames.length > 600) this.frames.shift(); // keep ~12 s
    };
    const sink = this.ctx.createGain();
    sink.gain.value = 0;
    src.connect(node).connect(sink).connect(this.ctx.destination);
  }

  private closeMic(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.ctx && this.ctx.state !== 'closed') void this.ctx.close();
    this.ctx = null;
  }

  /** Returns the server-clock time at which the chirp was first heard, or null. */
  private analyse(fromMs: number, toMs: number): { arrival: number; ratio: number } | null {
    const sel = this.frames.filter((f) => f.t >= fromMs && f.t <= toMs);
    if (sel.length < 10) return null;
    const rec = new Float32Array(sel.length * FRAME_SAMPLES);
    sel.forEach((f, i) => rec.set(f.data, i * FRAME_SAMPLES));
    const m = findChirp(rec, this.chirp);
    if (!m) return null;
    return { arrival: sel[0]!.t + (m.index / SAMPLE_RATE) * 1000, ratio: m.ratio };
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }

  private async measure(emit: (playAt: number) => void): Promise<{ latency: number; ratio: number } | null> {
    const playAt = this.client.serverNow + 1100;
    emit(playAt);
    await this.sleep(1100 + 1300);
    const hit = this.analyse(playAt - 300, playAt + 1100);
    if (!hit || hit.ratio < 9) return null;
    return { latency: hit.arrival - playAt, ratio: hit.ratio };
  }

  /** Several chirps, median of the hits: one noisy echo must not set a wrong offset. */
  private async measureMedian(emit: (playAt: number) => void, n = 3): Promise<{ latency: number; ratio: number } | null> {
    const hits: { latency: number; ratio: number }[] = [];
    for (let i = 0; i < n && !this.cancelled; i++) {
      const m = await this.measure(emit);
      if (m) hits.push(m);
    }
    if (hits.length < 2) return hits.length === 1 && n === 1 ? hits[0]! : null;
    const sorted = [...hits].sort((a, b) => a.latency - b.latency);
    const mid = sorted[Math.floor(sorted.length / 2)]!;
    return { latency: mid.latency, ratio: Math.min(...hits.map((h) => h.ratio)) };
  }

  async run(
    targets: DeviceInfo[],
    selfId: string,
    onProgress: (p: CalibrationProgress) => void,
  ): Promise<CalibrationResult[]> {
    this.cancelled = false;
    const results: CalibrationResult[] = [];
    const total = targets.length + 1;
    const push = (step: string) => onProgress({ step, done: results.length, total, results: [...results] });
    try {
      push('Opening microphone…');
      await this.openMic();
      await this.sleep(600); // let the mic settle

      push('Measuring this laptop (reference)…');
      const ref = await this.measureMedian((at) => this.client.player.playChirpAt(at, this.chirp, SAMPLE_RATE));
      if (!ref) {
        throw new Error(
          "The laptop's microphone couldn't hear its own speakers. Raise the volume, un-mute this laptop, and keep it in a quiet room.",
        );
      }

      for (const d of targets) {
        if (this.cancelled) break;
        if (d.id === selfId) continue;
        if (d.status !== 'online' || d.playState === 'idle' && d.rttMs === null) {
          results.push({ deviceId: d.id, name: d.name, latencyMs: null, offsetMs: null, status: 'skipped', confidence: 0 });
          push(`Skipping ${d.name} (sound not turned on)`);
          continue;
        }
        push(`Measuring ${d.name}…`);
        const m = await this.measureMedian((playAt) =>
          this.client.send({ t: 'beep', deviceId: d.id, runId: Math.random().toString(36).slice(2, 10), playAt }),
        );
        if (!m) {
          results.push({ deviceId: d.id, name: d.name, latencyMs: null, offsetMs: null, status: 'not-heard', confidence: 0 });
        } else {
          const offsetMs = Math.max(-1000, Math.min(1000, Math.round(ref.latency - m.latency)));
          this.client.send({ t: 'setDevice', deviceId: d.id, offsetMs });
          results.push({
            deviceId: d.id,
            name: d.name,
            latencyMs: Math.round(m.latency - ref.latency),
            offsetMs,
            status: 'ok',
            confidence: Math.round(m.ratio),
          });
        }
        push(`Measured ${d.name}`);
      }
      onProgress({ step: 'Done', done: total, total, results: [...results] });
      return results;
    } finally {
      this.closeMic();
    }
  }
}

/** Listener side: play the calibration chirp when the host asks for it. */
export function attachBeepResponder(client: RoomClient): void {
  const chirp = makeChirp(SAMPLE_RATE);
  client.onBeep((_runId, playAt) => {
    if (client.player.started) client.player.playChirpAt(playAt, chirp, SAMPLE_RATE);
  });
}
