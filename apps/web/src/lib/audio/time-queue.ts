/**
 * Pairs encoder/decoder outputs with the capture time of the frame they came from.
 *
 * WebCodecs preserves our timestamps only when frame durations are exact; Opus
 * priming and sample-count based timestamping can shift them. Frames are strictly
 * 1:1 and in order, so when the exact key is missing we fall back to FIFO order.
 */
export class CaptureTimeQueue {
  private m = new Map<number, number>();

  constructor(private readonly max = 64) {}

  push(key: number, captureMs: number): void {
    this.m.set(key, captureMs);
    if (this.m.size > this.max) this.m.delete(this.m.keys().next().value as number);
  }

  take(key: number): number | undefined {
    const exact = this.m.get(key);
    if (exact !== undefined) {
      this.m.delete(key);
      return exact;
    }
    const first = this.m.entries().next().value as [number, number] | undefined;
    if (!first) return undefined;
    this.m.delete(first[0]);
    return first[1];
  }

  clear(): void {
    this.m.clear();
  }
}
