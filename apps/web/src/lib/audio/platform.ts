/** Helpers that keep audio alive on phones: iOS silent switch, screen lock. */

interface AudioSessionNav {
  audioSession?: { type: string };
}

function silentWavUrl(): string {
  const sr = 8000;
  const samples = sr; // 1 second
  const buf = new ArrayBuffer(44 + samples * 2);
  const dv = new DataView(buf);
  const w = (o: number, s: string) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF');
  dv.setUint32(4, 36 + samples * 2, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, sr, true);
  dv.setUint32(28, sr * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  w(36, 'data');
  dv.setUint32(40, samples * 2, true);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

export class KeepAlive {
  private audio: HTMLAudioElement | null = null;
  private lock: WakeLockSentinel | null = null;
  private active = false;
  private onVis = () => {
    if (this.active && document.visibilityState === 'visible') void this.acquireLock();
  };

  /** Call from a user gesture. */
  async start(): Promise<void> {
    this.active = true;
    try {
      (navigator as unknown as AudioSessionNav).audioSession!.type = 'playback';
    } catch {
      /* not supported */
    }
    try {
      if (!this.audio) {
        const a = new Audio(silentWavUrl());
        a.loop = true;
        a.setAttribute('playsinline', '');
        this.audio = a;
      }
      await this.audio.play();
    } catch {
      /* autoplay blocked or unsupported: Web Audio still works on most platforms */
    }
    document.addEventListener('visibilitychange', this.onVis);
    await this.acquireLock();
  }

  private async acquireLock(): Promise<void> {
    try {
      if ('wakeLock' in navigator && !this.lock) {
        this.lock = await navigator.wakeLock.request('screen');
        this.lock.addEventListener('release', () => (this.lock = null));
      }
    } catch {
      /* denied (e.g. low battery) or insecure context */
    }
  }

  stop(): void {
    this.active = false;
    document.removeEventListener('visibilitychange', this.onVis);
    this.audio?.pause();
    void this.lock?.release().catch(() => undefined);
    this.lock = null;
  }
}
