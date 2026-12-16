import { SYNC } from './constants';

export interface DriftResult {
  action: 'slew' | 'jump';
  /** Playback rate to apply to the next chunk (1 = unchanged). */
  rate: number;
  /** Smoothed error in ms (positive = playing later than ideal). */
  errMs: number;
}

/**
 * Decides how to correct playback position error.
 *  - small errors: nudge playbackRate by at most ±0.4% (inaudible)
 *  - sustained errors over 40 ms: jump straight to the ideal position
 */
export class DriftController {
  private ema = 0;
  private hasEma = false;
  private bigCount = 0;

  constructor(
    private readonly jumpMs: number = SYNC.jumpMs,
    private readonly maxRate: number = SYNC.maxRate,
    private readonly deadZoneMs = 3,
    private readonly gainPerMs = 0.0004,
    private readonly alpha = 0.1,
    private readonly bigNeeded = 3,
  ) {}

  update(errMs: number): DriftResult {
    if (Math.abs(errMs) > this.jumpMs) {
      this.bigCount++;
      if (this.bigCount >= this.bigNeeded) {
        this.reset();
        return { action: 'jump', rate: 1, errMs: 0 };
      }
    } else {
      this.bigCount = 0;
    }
    const clamped = Math.max(-this.jumpMs, Math.min(this.jumpMs, errMs));
    this.ema = this.hasEma ? this.ema + this.alpha * (clamped - this.ema) : clamped;
    this.hasEma = true;
    if (Math.abs(this.ema) < this.deadZoneMs) return { action: 'slew', rate: 1, errMs: this.ema };
    const adj = Math.max(-this.maxRate, Math.min(this.maxRate, this.ema * this.gainPerMs));
    return { action: 'slew', rate: 1 + adj, errMs: this.ema };
  }

  reset(): void {
    this.ema = 0;
    this.hasEma = false;
    this.bigCount = 0;
  }
}
