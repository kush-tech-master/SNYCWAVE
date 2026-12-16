import type { Role } from '@syncwave/shared';

function randomId(len = 16): string {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, len * 2);
}

const get = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const set = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* private mode */
  }
};

/** One stable id per browser per role, so admin and listener tabs never collide. */
export function getDeviceId(role: Role): string {
  const k = `sw:device:${role}`;
  let id = get(k);
  if (!id || id.length < 8) {
    id = randomId();
    set(k, id);
  }
  return id;
}

export function defaultDeviceName(role: Role): string {
  if (role === 'admin') return 'Host laptop';
  const ua = navigator.userAgent;
  const tag = randomId(2).slice(0, 4).toUpperCase();
  if (/iPhone/.test(ua)) return `iPhone ${tag}`;
  if (/iPad/.test(ua)) return `iPad ${tag}`;
  if (/Android/.test(ua)) return `Android ${tag}`;
  if (/Macintosh/.test(ua)) return `Mac ${tag}`;
  if (/Windows/.test(ua)) return `Windows ${tag}`;
  return `Device ${tag}`;
}

export function getDeviceName(role: Role): string {
  const k = `sw:name:${role}`;
  let n = get(k);
  if (!n) {
    n = defaultDeviceName(role);
    set(k, n);
  }
  return n;
}
export const saveDeviceName = (role: Role, name: string) => set(`sw:name:${role}`, name);

export const getAdminKey = (code: string) => get(`sw:admin:${code}`);
export const saveAdminKey = (code: string, key: string) => set(`sw:admin:${code}`, key);
export function clearAdminKey(code: string) {
  try {
    localStorage.removeItem(`sw:admin:${code}`);
  } catch {
    /* ignore */
  }
}

export function getSessionPin(code: string): string | null {
  try {
    return sessionStorage.getItem(`sw:pin:${code}`);
  } catch {
    return null;
  }
}
export function saveSessionPin(code: string, pin: string) {
  try {
    sessionStorage.setItem(`sw:pin:${code}`, pin);
  } catch {
    /* ignore */
  }
}
