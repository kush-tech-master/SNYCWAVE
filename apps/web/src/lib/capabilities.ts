export interface HostSupport {
  /** Can share a tab / system audio (desktop Chrome / Edge). */
  ok: boolean;
  reasons: string[];
  /** Can host by streaming an audio/video file picked on this device (works on phones). */
  fileOk: boolean;
  fileReasons: string[];
  platform: 'mac' | 'windows' | 'linux' | 'ios' | 'android' | 'other';
}

export function detectPlatform(): HostSupport['platform'] {
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  if (/Macintosh/.test(ua)) return 'mac';
  if (/Windows/.test(ua)) return 'windows';
  if (/Linux/.test(ua)) return 'linux';
  return 'other';
}

/** Only desktop Chrome / Edge can capture audio (getDisplayMedia + WebCodecs Opus encoder). */
export function checkHostSupport(): HostSupport {
  const reasons: string[] = [];
  const platform = detectPlatform();
  if (typeof window === 'undefined') return { ok: false, reasons: ['Loading…'], fileOk: false, fileReasons: [], platform };
  const fileReasons: string[] = [];
  if (!window.isSecureContext) fileReasons.push('Streaming needs HTTPS (or http://localhost).');
  if (typeof AudioEncoder === 'undefined') fileReasons.push('This browser has no WebCodecs audio encoder. Update Chrome, Edge or Safari.');
  if (typeof AudioWorkletNode === 'undefined') fileReasons.push('AudioWorklet is not available in this browser.');
  if (platform === 'ios' || platform === 'android') {
    reasons.push('Phones can’t share other apps’ audio (browsers don’t allow it). You can still stream a music or video file from this phone, or host from a laptop.');
  }
  if (!window.isSecureContext) {
    reasons.push('Audio sharing needs HTTPS (or http://localhost). Open the site over HTTPS.');
  }
  if (!navigator.mediaDevices?.getDisplayMedia) {
    reasons.push('This browser cannot share screen/tab audio. Use Chrome or Edge on a computer.');
  }
  if (typeof AudioEncoder === 'undefined') {
    reasons.push('This browser has no WebCodecs Opus encoder. Use a recent Chrome or Edge.');
  }
  if (typeof AudioWorkletNode === 'undefined') reasons.push('AudioWorklet is not available in this browser.');
  return { ok: reasons.length === 0, reasons, fileOk: fileReasons.length === 0, fileReasons, platform };
}

export function canUseMic(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && window.isSecureContext;
}
