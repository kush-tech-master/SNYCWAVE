import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import { RedisStore, type DeviceRecord, type RoomRecord } from './store';

const URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
let available = false;
let store: RedisStore;
const code = `T${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

const room = (): RoomRecord => ({
  code,
  adminKeyHash: 'abc',
  adminDeviceId: null,
  delayMs: 600,
  pinHash: null,
  requireApproval: false,
  muteNew: false,
  stream: { active: false, streamId: 0, sampleRate: 48000, channels: 2 },
  createdAt: Date.now(),
});

beforeAll(async () => {
  const probe = new Redis(URL, { lazyConnect: true, maxRetriesPerRequest: 0, retryStrategy: () => null });
  probe.on('error', () => undefined);
  try {
    await probe.connect();
    await probe.ping();
    available = true;
    store = RedisStore.connect(URL);
  } catch {
    available = false;
  } finally {
    probe.disconnect();
  }
});
afterAll(async () => {
  if (available) {
    await store.deleteRoom(code);
    await store.close();
  }
});

describe('RedisStore (skipped when Redis is unreachable)', () => {
  it('creates rooms atomically, persists devices, keeps TTL on save', async (ctx) => {
    if (!available) return ctx.skip();
    expect(await store.createRoom(room(), 60)).toBe(true);
    expect(await store.createRoom(room(), 60)).toBe(false); // NX
    const r = (await store.getRoom(code))!;
    r.delayMs = 900;
    await store.saveRoom(r);
    expect((await store.getRoom(code))!.delayMs).toBe(900);
    const dev: DeviceRecord = { id: 'dev-1', name: 'P', role: 'listener', muted: true, volume: 0.5, offsetMs: -20, channel: 'left', approved: true, banned: false, joinedAt: 1, lastSeen: 1 };
    await store.saveDevice(code, dev);
    expect(await store.listDevices(code)).toEqual([dev]);
    const redis = new Redis(URL);
    const ttl = await redis.ttl(`sw:r:${code}`);
    redis.disconnect();
    expect(ttl).toBeGreaterThan(0); // KEEPTTL: saves never drop the expiry
    await store.expire(code, 1800);
  });

  it('ownership: only one node can claim a room; refresh/release are owner-only', async (ctx) => {
    if (!available) return ctx.skip();
    const a = await store.claimOwner(code, 'node-a', 'wss://a', 5000);
    expect(a).toMatchObject({ mine: true });
    const b = await store.claimOwner(code, 'node-b', 'wss://b', 5000);
    expect(b).toMatchObject({ mine: false, id: 'node-a', url: 'wss://a' });
    expect(await store.refreshOwner(code, 'node-b', 'wss://b', 5000)).toBe(false);
    expect(await store.refreshOwner(code, 'node-a', 'wss://a', 5000)).toBe(true);
    await store.releaseOwner(code, 'node-b');
    expect((await store.claimOwner(code, 'node-b', 'wss://b', 5000)).mine).toBe(false);
    await store.releaseOwner(code, 'node-a');
    expect((await store.claimOwner(code, 'node-b', 'wss://b', 5000)).mine).toBe(true);
    await store.releaseOwner(code, 'node-b');
  });

  it('rate-limit counters increment within a window', async (ctx) => {
    if (!available) return ctx.skip();
    const key = `test:${code}`;
    expect(await store.hit(key, 30)).toBe(1);
    expect(await store.hit(key, 30)).toBe(2);
  });
});
