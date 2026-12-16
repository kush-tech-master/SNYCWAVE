import { FRAME_MS, SYNC } from './constants';

/**
 * Assigns server-clock capture timestamps to fixed-size audio frames using a
 * running frame count (immune to scheduling jitter), and re-anchors only when
 * the audio clock has genuinely drifted from the server clock.
 *
 * Arrival jitter only ever makes frames look *late*, so the minimum observed
 * lag over a window is a robust drift estimate.
 */
export class CaptureClock {
  private anchor: number | null = null;
  private count = 0;
  private lags: number[] = [];
  realignments = 0;

  constructor(
    private readonly frameMs = FRAME_MS,
    private readonly thresholdMs: number = SYNC.captureRealignMs,
    private readonly windowFrames = 100,
    /** first check comes early so the initial anchor (taken from one jittery arrival) is corrected quickly */
    private readonly firstWindowFrames = 25,
  ) {}

  private checked = false;

  /** @param arrivalServerMs server-clock time when the just-completed frame was delivered. Returns the frame's capture start time. */
  next(arrivalServerMs: number): number {
    if (this.anchor === null) {
      this.anchor = arrivalServerMs - this.frameMs;
      this.count = 0;
    }
    const expected = this.anchor + this.count * this.frameMs;
    const lag = arrivalServerMs - this.frameMs - expected;
    this.lags.push(lag);
    if (this.lags.length >= (this.checked ? this.windowFrames : this.firstWindowFrames)) {
      this.checked = true;
      const minLag = Math.min(...this.lags);
      this.lags = [];
      if (Math.abs(minLag) > this.thresholdMs) {
        this.anchor += minLag;
        this.realignments++;
      }
    }
    const ts = this.anchor + this.count * this.frameMs;
    this.count++;
    return ts;
  }

  reset(): void {
    this.anchor = null;
    this.count = 0;
    this.lags = [];
    this.checked = false;
  }
}
