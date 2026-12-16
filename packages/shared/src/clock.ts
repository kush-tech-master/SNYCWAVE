import { SYNC } from './constants';

interface Sample {
  rtt: number;
  offset: number;
}

/**
 * NTP-style clock estimator. offset = serverTime - (sent + received) / 2, so
 * serverTime ≈ clientTime + offset. Only the lowest-RTT samples are trusted
 * (median of the best N) because they carry the least queueing asymmetry.
 */
export class ClockEstimator {
  private samples: Sample[] = [];

  constructor(
    private readonly maxSamples = 30,
    private readonly best: number = SYNC.bestSamples,
  ) {}

  addSample(sent: number, serverTime: number, received: number): void {
    const rtt = received - sent;
    if (!Number.isFinite(rtt) || rtt < 0 || !Number.isFinite(serverTime)) return;
    this.samples.push({ rtt, offset: serverTime - (sent + received) / 2 });
    if (this.samples.length > this.maxSamples) this.samples.shift();
  }

  get ready(): boolean {
    return this.samples.length >= 3;
  }

  get sampleCount(): number {
    return this.samples.length;
  }

  private bestSamples(): Sample[] {
    return [...this.samples].sort((a, b) => a.rtt - b.rtt).slice(0, this.best);
  }

  /** server - client, in ms. 0 until the first sample arrives. */
  get offset(): number {
    if (!this.samples.length) return 0;
    const offsets = this.bestSamples()
      .map((s) => s.offset)
      .sort((a, b) => a - b);
    const mid = Math.floor(offsets.length / 2);
    return offsets.length % 2 ? offsets[mid]! : (offsets[mid - 1]! + offsets[mid]!) / 2;
  }

  /** Smoothed round-trip estimate (median of the best samples). */
  get rtt(): number {
    if (!this.samples.length) return 0;
    const rtts = this.bestSamples()
      .map((s) => s.rtt)
      .sort((a, b) => a - b);
    return rtts[Math.floor(rtts.length / 2)]!;
  }

  toServer(clientMs: number): number {
    return clientMs + this.offset;
  }

  toClient(serverMs: number): number {
    return serverMs - this.offset;
  }

  reset(): void {
    this.samples = [];
  }
}
