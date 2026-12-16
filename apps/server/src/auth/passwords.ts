import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';

// scrypt is built into Node (no native addon to break in CI/Docker) and is an OWASP-approved KDF.
const N = 2 ** 15;
const R = 8;
const P = 1;
const KEYLEN = 32;

const scrypt = (pw: string, salt: Buffer, opts: ScryptOptions): Promise<Buffer> =>
  new Promise((res, rej) => scryptCb(pw, salt, KEYLEN, opts, (e, k) => (e ? rej(e) : res(k))));

const maxmem = (n: number, r: number) => 128 * n * r * 2;

/** Format: scrypt$N$r$p$salt$hash (base64url). */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, { N, r: R, p: P, maxmem: maxmem(N, R) });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, salt, hash] = parts as [string, string, string, string, string, string];
  const expected = Buffer.from(hash, 'base64url');
  const key = await scrypt(password, Buffer.from(salt, 'base64url'), {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: maxmem(Number(n), Number(r)),
  });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/** Burns the same CPU as a real check so unknown emails are not distinguishable by timing. */
let dummy: Promise<string> | null = null;
export async function fakeVerify(password: string): Promise<void> {
  dummy ??= hashPassword('dummy-password');
  await verifyPassword(password, await dummy);
}
