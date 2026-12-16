/**
 * "Movie screen": shows the shared tab's video on the host laptop delayed by the
 * same amount as the phones' audio so lips match. Frames are downscaled bitmaps
 * kept in a queue and painted when their (arrival + delay) time is due.
 */

interface TrackProcessor {
  readable: ReadableStream<VideoFrame>;
}
declare const MediaStreamTrackProcessor: new (init: { track: MediaStreamTrack }) => TrackProcessor;

export const movieScreenSupported = (): boolean =>
  typeof MediaStreamTrackProcessor !== 'undefined' && typeof createImageBitmap !== 'undefined';

export type MovieQuality = 'low' | 'medium' | 'high';
const WIDTHS: Record<MovieQuality, number> = { low: 640, medium: 960, high: 1280 };
const MAX_FPS = 30;

interface Frame {
  t: number;
  bmp: ImageBitmap;
}

export class DelayedVideo {
  private queue: Frame[] = [];
  private running = false;
  private raf = 0;
  private reader: ReadableStreamDefaultReader<VideoFrame> | null = null;
  private lastDrawn: Frame | null = null;
  delayMs = 600;
  offsetMs = 0;
  quality: MovieQuality = 'medium';

  constructor(private readonly canvas: HTMLCanvasElement) {}

  get bufferedFrames(): number {
    return this.queue.length;
  }

  async start(track: MediaStreamTrack): Promise<void> {
    this.stop();
    this.running = true;
    const proc = new MediaStreamTrackProcessor({ track });
    const reader = proc.readable.getReader();
    this.reader = reader;
    this.paint();
    let lastKept = 0;
    void (async () => {
      while (this.running) {
        const { value: frame, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done || !frame) break;
        const now = performance.now();
        if (now - lastKept < 1000 / MAX_FPS - 2) {
          frame.close();
          continue;
        }
        lastKept = now;
        try {
          const bmp = await createImageBitmap(frame, { resizeWidth: WIDTHS[this.quality], resizeQuality: 'low' });
          this.queue.push({ t: now, bmp });
          // bound memory: delay worth of frames + slack
          const max = Math.ceil(((this.delayMs + Math.max(0, this.offsetMs)) / 1000) * MAX_FPS) + 12;
          while (this.queue.length > max) this.queue.shift()!.bmp.close();
        } finally {
          frame.close();
        }
      }
    })();
  }

  setDelay(ms: number): void {
    this.delayMs = ms;
  }

  private paint = (): void => {
    if (!this.running) return;
    const due = performance.now() - this.delayMs - this.offsetMs;
    let pick: Frame | null = null;
    while (this.queue.length && this.queue[0]!.t <= due) {
      if (pick && pick !== this.lastDrawn) pick.bmp.close();
      pick = this.queue.shift()!;
    }
    if (pick) {
      if (this.canvas.width !== pick.bmp.width || this.canvas.height !== pick.bmp.height) {
        this.canvas.width = pick.bmp.width;
        this.canvas.height = pick.bmp.height;
      }
      this.canvas.getContext('2d')?.drawImage(pick.bmp, 0, 0);
      this.lastDrawn?.bmp.close();
      this.lastDrawn = pick;
    }
    this.raf = requestAnimationFrame(this.paint);
  };

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
    void this.reader?.cancel().catch(() => undefined);
    this.reader = null;
    for (const f of this.queue) f.bmp.close();
    this.queue = [];
    this.lastDrawn?.bmp.close();
    this.lastDrawn = null;
    const ctx = this.canvas.getContext('2d');
    ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }
}
