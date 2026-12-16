import { Redis } from 'ioredis';
import type { ChannelMode, Role, StreamInfo } from '@syncwave/shared';

/** Persisted room (everything except live sockets). */
export interface RoomRecord {
  code: string;
  adminKeyHash: string;
  adminDeviceId: string | null;
  delayMs: number;
  pinHash: string | null;
  requireApproval: boolean;
  /** New devices join muted (set by "mute everyone"). */
  muteNew: boolean;
  stream: StreamInfo;
  createdAt: number;
  /** Set when the room was opened from a saved room of a signed-in user. */
  ownerId?: string | null;
}

export interface DeviceRecord {
  id: string;
  name: string;
  role: Role;
  muted: boolean;
  volume: number;
  offsetMs: number;
  channel: ChannelMode;
  approved: boolean;
  banned: boolean;
  joinedAt: number;
  lastSeen: number;
}

export interface OwnerInfo {
  id: string;
  url: string;
  mine: boolean;
}

export interface RoomStore {
  createRoom(rec: RoomRecord, ttlSec: number): Promise<boolean>;
  getRoom(code: string): Promise<RoomRecord | null>;
  saveRoom(rec: RoomRecord): Promise<void>;
  deleteRoom(code: string): Promise<void>;
  listDevices(code: string): Promise<DeviceRecord[]>;
  saveDevice(code: string, dev: DeviceRecord): Promise<void>;
  expire(code: string, ttlSec: number): Promise<void>;
  claimOwner(code: string, id: string, url: string, ttlMs: number): Promise<OwnerInfo>;
  refreshOwner(code: string, id: string, url: string, ttlMs: number): Promise<boolean>;
  releaseOwner(code: string, id: string): Promise<void>;
  /** Fixed-window counter, returns the new count. */
  hit(key: string, windowSec: number): Promise<number>;
  close(): Promise<void>;
}

// ---------------------------------------------------------------- memory

export class MemoryStore implements RoomStore {
  private rooms = new Map<string, { rec: RoomRecord; exp: number }>();
  private devices = new Map<string, Map<string, DeviceRecord>>();
  private owners = new Map<string, { id: string; url: string; exp: number }>();
  private counters = new Map<string, { n: number; exp: number }>();

  private alive(code: string) {
    const r = this.rooms.get(code);
    if (r && r.exp < Date.now()) {
      this.rooms.delete(code);
      this.devices.delete(code);
      return undefined;
    }
    return r;
  }
  async createRoom(rec: RoomRecord, ttlSec: number) {
    if (this.alive(rec.code)) return false;
    this.rooms.set(rec.code, { rec: structuredClone(rec), exp: Date.now() + ttlSec * 1000 });
    this.devices.set(rec.code, new Map());
    return true;
  }
  async getRoom(code: string) {
    const r = this.alive(code);
    return r ? structuredClone(r.rec) : null;
  }
  async saveRoom(rec: RoomRecord) {
    const r = this.alive(rec.code);
    if (r) r.rec = structuredClone(rec);
  }
  async deleteRoom(code: string) {
    this.rooms.delete(code);
    this.devices.delete(code);
  }
  async listDevices(code: string) {
    return [...(this.devices.get(code)?.values() ?? [])].map((d) => structuredClone(d));
  }
  async saveDevice(code: string, dev: DeviceRecord) {
    this.devices.get(code)?.set(dev.id, structuredClone(dev));
  }
  async expire(code: string, ttlSec: number) {
    const r = this.rooms.get(code);
    if (r) r.exp = Date.now() + ttlSec * 1000;
  }
  async claimOwner(code: string, id: string, url: string, ttlMs: number): Promise<OwnerInfo> {
    const cur = this.owners.get(code);
    if (!cur || cur.exp < Date.now() || cur.id === id) {
      this.owners.set(code, { id, url, exp: Date.now() + ttlMs });
      return { id, url, mine: true };
    }
    return { id: cur.id, url: cur.url, mine: false };
  }
  async refreshOwner(code: string, id: string, url: string, ttlMs: number) {
    const cur = this.owners.get(code);
    if (cur && cur.id === id && cur.exp >= Date.now()) {
      cur.exp = Date.now() + ttlMs;
      return true;
    }
    return false;
  }
  async releaseOwner(code: string, id: string) {
    if (this.owners.get(code)?.id === id) this.owners.delete(code);
  }
  async hit(key: string, windowSec: number) {
    const now = Date.now();
    const c = this.counters.get(key);
    if (!c || c.exp < now) {
      this.counters.set(key, { n: 1, exp: now + windowSec * 1000 });
      return 1;
    }
    return ++c.n;
  }
  async close() {}
}

// ----------------------------------------------------------------- redis

const REFRESH_LUA = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`;
const RELEASE_LUA = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;

export class RedisStore implements RoomStore {
  constructor(private readonly redis: Redis) {}

  static connect(url: string): RedisStore {
    return new RedisStore(new Redis(url, { maxRetriesPerRequest: 3, enableReadyCheck: true }));
  }

  private rk = (c: string) => `sw:r:${c}`;
  private dk = (c: string) => `sw:d:${c}`;
  private ok = (c: string) => `sw:o:${c}`;

  async createRoom(rec: RoomRecord, ttlSec: number) {
    const res = await this.redis.set(this.rk(rec.code), JSON.stringify(rec), 'EX', ttlSec, 'NX');
    return res === 'OK';
  }
  async getRoom(code: string) {
    const raw = await this.redis.get(this.rk(code));
    return raw ? (JSON.parse(raw) as RoomRecord) : null;
  }
  async saveRoom(rec: RoomRecord) {
    // KEEPTTL so persistence writes never extend/shrink the lifetime
    await this.redis.set(this.rk(rec.code), JSON.stringify(rec), 'KEEPTTL');
  }
  async deleteRoom(code: string) {
    await this.redis.del(this.rk(code), this.dk(code));
  }
  async listDevices(code: string) {
    const all = await this.redis.hgetall(this.dk(code));
    return Object.values(all).map((v) => JSON.parse(v) as DeviceRecord);
  }
  async saveDevice(code: string, dev: DeviceRecord) {
    await this.redis.hset(this.dk(code), dev.id, JSON.stringify(dev));
  }
  async expire(code: string, ttlSec: number) {
    await this.redis.multi().expire(this.rk(code), ttlSec).expire(this.dk(code), ttlSec).exec();
  }
  async claimOwner(code: string, id: string, url: string, ttlMs: number): Promise<OwnerInfo> {
    const val = `${id}|${url}`;
    const set = await this.redis.set(this.ok(code), val, 'PX', ttlMs, 'NX');
    if (set === 'OK') return { id, url, mine: true };
    const cur = (await this.redis.get(this.ok(code))) ?? '';
    const [curId = '', ...rest] = cur.split('|');
    if (curId === id) {
      await this.redis.pexpire(this.ok(code), ttlMs);
      return { id, url, mine: true };
    }
    return { id: curId, url: rest.join('|'), mine: false };
  }
  async refreshOwner(code: string, id: string, url: string, ttlMs: number) {
    const r = await this.redis.eval(REFRESH_LUA, 1, this.ok(code), `${id}|${url}`, String(ttlMs));
    return r === 1;
  }
  async releaseOwner(code: string, id: string) {
    // value includes url; compare on prefix by reading first (rare, shutdown path)
    const cur = await this.redis.get(this.ok(code));
    if (cur && cur.startsWith(`${id}|`)) await this.redis.eval(RELEASE_LUA, 1, this.ok(code), cur);
  }
  async hit(key: string, windowSec: number) {
    const k = `sw:l:${key}`;
    const res = await this.redis.multi().incr(k).expire(k, windowSec, 'NX').exec();
    return Number(res?.[0]?.[1] ?? 1);
  }
  async close() {
    await this.redis.quit().catch(() => this.redis.disconnect());
  }
}
