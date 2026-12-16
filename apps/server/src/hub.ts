import type { WebSocket } from 'ws';
import {
  DELAY_DEFAULT_MS,
  DELAY_MAX_MS,
  DELAY_MIN_MS,
  MAX_SEND_QUEUE_BYTES,
  OFFSET_MAX_MS,
  OFFSET_MIN_MS,
  TIMING,
  WS_CLOSE,
  clientMessageSchema,
  generateRoomCode,
  hiresNow,
  isValidCode,
  normalizeCode,
  peekPacketHeader,
  type ChannelMode,
  type ClientMessage,
  type CreateRoomRequest,
  type CreateRoomResponse,
  type DeviceInfo,
  type ErrorCode,
  type PlayState,
  type Quality,
  type Role,
  type RoomInfoResponse,
  type RoomState,
  type SelfConfig,
  type ServerMessage,
} from '@syncwave/shared';
import type { Config } from './config';
import type { Metrics } from './metrics';
import type { DeviceRecord, RoomRecord, RoomStore } from './store';
import { TokenBucket, cryptoRandomInt, newAdminKey, safeEqualHex, sha256, clamp } from './util';

type Logger = {
  info: (o: unknown, m?: string) => void;
  warn: (o: unknown, m?: string) => void;
  error: (o: unknown, m?: string) => void;
  debug: (o: unknown, m?: string) => void;
};

export interface Conn {
  id: number;
  ws: WebSocket;
  ip: string;
  room: LiveRoom | null;
  device: LiveDevice | null;
  /** control-message limiter */
  limiter: TokenBucket;
  /** admin audio limiter (nominal 50 pkt/s) */
  audioLimiter: TokenBucket;
  invalidCount: number;
  lastSeen: number;
  closed: boolean;
}

interface LiveDevice {
  rec: DeviceRecord;
  conn: Conn | null;
  playState: PlayState;
  rttMs: number | null;
  syncErrMs: number | null;
  reportAt: number;
  offlineSince: number | null;
}

class WrongNodeError extends Error {
  constructor(public readonly nodeUrl: string) {
    super('wrong_node');
  }
}

const ACTIVE_TTL_SEC = 12 * 3600;
const OWNER_TTL_MS = 20_000;
const SWEEP_MS = 5_000;
const ADMIN_STALE_MS = 25_000;

export class LiveRoom {
  devices = new Map<string, LiveDevice>();
  adminConn: Conn | null = null;
  adminAwayTimer: NodeJS.Timeout | null = null;
  idleSince: number | null = null;
  listTimer: NodeJS.Timeout | null = null;
  lastListAt = 0;
  lastRefreshAt = 0;
  closed = false;

  constructor(public rec: RoomRecord) {}

  get code() {
    return this.rec.code;
  }

  connections(): Conn[] {
    const out: Conn[] = [];
    for (const d of this.devices.values()) if (d.conn) out.push(d.conn);
    return out;
  }

  state(): RoomState {
    return {
      code: this.rec.code,
      delayMs: this.rec.delayMs,
      stream: this.rec.stream,
      adminOnline: !!this.adminConn,
      hasPin: !!this.rec.pinHash,
      requireApproval: this.rec.requireApproval,
    };
  }
}

export class Hub {
  private rooms = new Map<string, LiveRoom>();
  private loading = new Map<string, Promise<LiveRoom | null>>();
  private connSeq = 0;
  private sweeper: NodeJS.Timeout | null = null;

  constructor(
    private readonly store: RoomStore,
    private readonly cfg: Config,
    private readonly log: Logger,
    readonly metrics: Metrics,
  ) {
  }

  /** Refresh point-in-time gauges; call right before a scrape. */
  updateGauges(): void {
    this.metrics.rooms.set(this.rooms.size);
    let n = 0;
    for (const r of this.rooms.values()) n += r.connections().length;
    this.metrics.devices.set(n);
  }

  start(): void {
    this.sweeper = setInterval(() => void this.sweep().catch((e) => this.log.error(e, 'sweep failed')), SWEEP_MS);
    this.sweeper.unref();
  }

  // ------------------------------------------------------------ HTTP-facing

  /** Codes reserved by saved rooms must never be handed to anonymous rooms. */
  reservedCheck: ((code: string) => Promise<boolean>) | null = null;

  /**
   * Opens (or re-enters) the live room for a saved code on behalf of its owner.
   * The owner is authenticated by the caller; a fresh admin key is issued each time.
   */
  async openOwnedRoom(o: { code: string; ownerId: string; delayMs: number; pinHash: string | null; requireApproval: boolean }): Promise<CreateRoomResponse> {
    const adminKey = newAdminKey();
    const hash = sha256(adminKey);
    const live = this.rooms.get(o.code);
    if (live) {
      live.rec.adminKeyHash = hash;
      live.rec.ownerId = o.ownerId;
      this.persistRoom(live);
      return { code: o.code, adminKey, delayMs: live.rec.delayMs };
    }
    const existing = await this.store.getRoom(o.code);
    if (existing) {
      if (existing.ownerId !== o.ownerId) throw new Error('code in use');
      existing.adminKeyHash = hash;
      await this.store.saveRoom(existing);
      return { code: o.code, adminKey, delayMs: existing.delayMs };
    }
    const rec: RoomRecord = {
      code: o.code,
      adminKeyHash: hash,
      adminDeviceId: null,
      delayMs: clamp(o.delayMs, DELAY_MIN_MS, DELAY_MAX_MS),
      pinHash: o.pinHash,
      requireApproval: o.requireApproval,
      muteNew: false,
      stream: { active: false, streamId: 0, sampleRate: 48000, channels: 2 },
      createdAt: Date.now(),
      ownerId: o.ownerId,
    };
    if (!(await this.store.createRoom(rec, TIMING.emptyRoomMs / 1000))) throw new Error('code in use');
    return { code: o.code, adminKey, delayMs: rec.delayMs };
  }

  async createRoom(opts: CreateRoomRequest): Promise<CreateRoomResponse> {
    const adminKey = newAdminKey();
    for (let attempt = 0; attempt < 12; attempt++) {
      const code = generateRoomCode(cryptoRandomInt);
      if (this.reservedCheck && (await this.reservedCheck(code))) continue;
      const rec: RoomRecord = {
        code,
        adminKeyHash: sha256(adminKey),
        adminDeviceId: null,
        delayMs: clamp(opts.delayMs ?? DELAY_DEFAULT_MS, DELAY_MIN_MS, DELAY_MAX_MS),
        pinHash: opts.pin ? sha256(`pin:${code}:${opts.pin}`) : null,
        requireApproval: !!opts.requireApproval,
        muteNew: false,
        stream: { active: false, streamId: 0, sampleRate: 48000, channels: 2 },
        createdAt: Date.now(),
      };
      if (await this.store.createRoom(rec, TIMING.emptyRoomMs / 1000)) {
        return { code, adminKey, delayMs: rec.delayMs };
      }
    }
    throw new Error('could not allocate a room code');
  }

  async roomInfo(rawCode: string): Promise<RoomInfoResponse | null> {
    const code = normalizeCode(rawCode);
    if (!isValidCode(code)) return null;
    const live = this.rooms.get(code);
    const rec = live?.rec ?? (await this.store.getRoom(code));
    if (!rec) return null;
    let online = 0;
    if (live) for (const d of live.devices.values()) if (d.rec.role === 'listener' && d.conn) online++;
    return {
      code,
      hasPin: !!rec.pinHash,
      requireApproval: rec.requireApproval,
      adminOnline: !!live?.adminConn,
      streaming: rec.stream.active,
      full: online >= this.cfg.maxDevices,
    };
  }

  // -------------------------------------------------------------- sockets

  newConn(ws: WebSocket, ip: string): Conn {
    return {
      id: ++this.connSeq,
      ws,
      ip,
      room: null,
      device: null,
      limiter: new TokenBucket(30, 60),
      audioLimiter: new TokenBucket(120, 240),
      invalidCount: 0,
      lastSeen: Date.now(),
      closed: false,
    };
  }

  private send(conn: Conn, msg: ServerMessage): void {
    if (conn.closed || conn.ws.readyState !== 1) return;
    conn.ws.send(JSON.stringify(msg));
  }

  private sendRaw(conn: Conn, json: string): void {
    if (conn.closed || conn.ws.readyState !== 1) return;
    conn.ws.send(json);
  }

  private fail(conn: Conn, code: ErrorCode, message: string, close?: number, extra?: { nodeUrl?: string }): void {
    this.send(conn, { t: 'error', code, message, ...extra });
    if (close !== undefined) {
      conn.closed = true;
      try {
        conn.ws.close(close, code);
      } catch {
        /* already closed */
      }
    }
  }

  async onText(conn: Conn, raw: string): Promise<void> {
    conn.lastSeen = Date.now();
    if (!conn.limiter.take()) {
      this.fail(conn, 'rate_limited', 'Too many messages', WS_CLOSE.rateLimited);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return this.invalid(conn);
    }
    const result = clientMessageSchema.safeParse(parsed);
    if (!result.success) return this.invalid(conn);
    try {
      await this.handle(conn, result.data);
    } catch (err) {
      this.log.error({ err }, 'message handler failed');
      this.fail(conn, 'invalid', 'Internal error');
    }
  }

  private invalid(conn: Conn): void {
    if (++conn.invalidCount > 10) this.fail(conn, 'invalid', 'Too many invalid messages', WS_CLOSE.badRequest);
    else this.send(conn, { t: 'error', code: 'invalid', message: 'Invalid message' });
  }

  private async handle(conn: Conn, msg: ClientMessage): Promise<void> {
    if (msg.t === 'join') return this.handleJoin(conn, msg);
    if (msg.t === 'ping') return this.send(conn, { t: 'pong', c: msg.c, s: hiresNow() });
    const room = conn.room;
    const dev = conn.device;
    if (!room || !dev) return this.fail(conn, 'not_joined', 'Join a room first');

    if (msg.t === 'report') {
      dev.playState = msg.state;
      dev.rttMs = msg.rttMs ?? dev.rttMs;
      dev.syncErrMs = msg.syncErrMs ?? dev.syncErrMs;
      dev.reportAt = Date.now();
      if (msg.rttMs !== undefined) this.metrics.rtt.observe(msg.rttMs);
      if (msg.syncErrMs !== undefined && msg.state === 'playing') this.metrics.syncError.observe(Math.abs(msg.syncErrMs));
      this.markListDirty(room);
      return;
    }
    if (msg.t === 'setSelf') {
      dev.rec.offsetMs = clamp(msg.offsetMs, OFFSET_MIN_MS, OFFSET_MAX_MS);
      this.persistDevice(room, dev);
      this.markListDirty(room);
      return;
    }

    // -------- everything below is admin-only
    if (dev.rec.role !== 'admin' || room.adminConn !== conn) {
      this.metrics.adminDenied.inc();
      return this.fail(conn, 'forbidden', 'Admin only');
    }
    switch (msg.t) {
      case 'mute': {
        const target = room.devices.get(msg.deviceId);
        if (!target) return this.fail(conn, 'unknown_device', 'Unknown device');
        target.rec.muted = msg.muted;
        this.pushConfig(target);
        this.persistDevice(room, target);
        this.markListDirty(room, true);
        return;
      }
      case 'muteAll': {
        room.rec.muteNew = msg.muted;
        for (const d of room.devices.values()) {
          if (d.rec.role === 'admin' || d.rec.banned) continue;
          d.rec.muted = msg.muted;
          this.pushConfig(d);
          this.persistDevice(room, d);
        }
        this.persistRoom(room);
        this.markListDirty(room, true);
        return;
      }
      case 'setDelay': {
        room.rec.delayMs = Math.round(msg.delayMs);
        this.persistRoom(room);
        this.broadcastRoom(room);
        return;
      }
      case 'stream': {
        room.rec.stream = {
          active: msg.active,
          streamId: msg.streamId,
          sampleRate: msg.sampleRate,
          channels: msg.channels,
        };
        this.persistRoom(room);
        this.broadcastRoom(room);
        return;
      }
      case 'kick': {
        const target = room.devices.get(msg.deviceId);
        if (!target || target.rec.role === 'admin') return this.fail(conn, 'unknown_device', 'Unknown device');
        this.ban(room, target);
        return;
      }
      case 'approve': {
        const target = room.devices.get(msg.deviceId);
        if (!target || target.rec.role === 'admin') return this.fail(conn, 'unknown_device', 'Unknown device');
        if (!msg.allow) return this.ban(room, target);
        target.rec.approved = true;
        this.persistDevice(room, target);
        if (target.conn) this.sendJoined(room, target);
        this.markListDirty(room, true);
        return;
      }
      case 'setDevice': {
        const target = room.devices.get(msg.deviceId);
        if (!target) return this.fail(conn, 'unknown_device', 'Unknown device');
        if (msg.volume !== undefined) target.rec.volume = msg.volume;
        if (msg.offsetMs !== undefined) target.rec.offsetMs = msg.offsetMs;
        if (msg.channel !== undefined) target.rec.channel = msg.channel as ChannelMode;
        this.pushConfig(target);
        this.persistDevice(room, target);
        this.markListDirty(room, true);
        return;
      }
      case 'setRoom': {
        if (msg.pin !== undefined) room.rec.pinHash = msg.pin ? sha256(`pin:${room.code}:${msg.pin}`) : null;
        if (msg.requireApproval !== undefined) room.rec.requireApproval = msg.requireApproval;
        this.persistRoom(room);
        this.broadcastRoom(room);
        return;
      }
      case 'transfer': {
        const target = room.devices.get(msg.deviceId);
        if (!target || !target.conn || target.rec.role !== 'listener' || !target.rec.approved) {
          return this.fail(conn, 'unknown_device', 'Target must be an online listener');
        }
        const key = newAdminKey();
        room.rec.adminKeyHash = sha256(key);
        room.rec.adminDeviceId = target.rec.id;
        room.rec.stream = { ...room.rec.stream, active: false };
        dev.rec.role = 'listener';
        target.rec.role = 'admin';
        target.rec.muted = false;
        this.persistRoom(room);
        this.persistDevice(room, dev);
        this.persistDevice(room, target);
        this.send(target.conn, { t: 'adminKey', adminKey: key });
        this.send(conn, { t: 'demoted' });
        room.adminConn = null;
        this.broadcastRoom(room);
        this.markListDirty(room, true);
        return;
      }
      case 'beep': {
        const target = room.devices.get(msg.deviceId);
        if (!target?.conn) return this.fail(conn, 'unknown_device', 'Device offline');
        this.send(target.conn, { t: 'beep', runId: msg.runId, playAt: msg.playAt });
        return;
      }
      case 'endRoom': {
        await this.closeRoom(room, 'ended');
        return;
      }
    }
  }

  // ------------------------------------------------------------------ join

  private async handleJoin(conn: Conn, msg: Extract<ClientMessage, { t: 'join' }>): Promise<void> {
    if (conn.room) return this.fail(conn, 'already_joined', 'Already joined');
    const joinHits = await this.store.hit(`join:${conn.ip}`, 60);
    if (joinHits > 40 * this.cfg.rateScale) {
      this.metrics.joins.inc({ result: 'rate_limited' });
      return this.fail(conn, 'rate_limited', 'Too many join attempts', WS_CLOSE.rateLimited);
    }
    const code = normalizeCode(msg.code);
    let live: LiveRoom | null;
    try {
      live = isValidCode(code) ? await this.ensureLive(code) : null;
    } catch (e) {
      if (e instanceof WrongNodeError) {
        this.metrics.joins.inc({ result: 'wrong_node' });
        return this.fail(conn, 'wrong_node', 'Room is hosted on another node', WS_CLOSE.wrongNode, {
          nodeUrl: e.nodeUrl,
        });
      }
      throw e;
    }
    if (!live || live.closed) return this.joinFailure(conn, 'not_found', 'Room not found');

    const room = live;
    let dev = room.devices.get(msg.deviceId);

    if (msg.role === 'admin') {
      const ok = !!msg.adminKey && safeEqualHex(sha256(msg.adminKey), room.rec.adminKeyHash);
      if (!ok) return this.joinFailure(conn, 'bad_key', 'Invalid admin key');
      if (room.adminConn && room.adminConn !== conn) {
        this.fail(room.adminConn, 'invalid', 'Replaced by a newer admin session', WS_CLOSE.replaced);
        this.detachConn(room.adminConn, false);
      }
      if (!dev) dev = this.newDevice(room, msg.deviceId, msg.name, 'admin', true);
      dev.rec.role = 'admin';
      dev.rec.approved = true;
      dev.rec.banned = false;
      room.rec.adminDeviceId = dev.rec.id;
      room.adminConn = conn;
      if (room.adminAwayTimer) clearTimeout(room.adminAwayTimer);
      room.adminAwayTimer = null;
      this.persistRoom(room);
    } else {
      if (dev?.rec.banned) return this.fail(conn, 'kicked', 'You were removed from this room', WS_CLOSE.kicked);
      if (dev?.rec.role === 'admin') return this.joinFailure(conn, 'forbidden', 'This device is the room admin');
      if (room.rec.pinHash) {
        const given = msg.pin ? sha256(`pin:${room.code}:${msg.pin}`) : '';
        if (!given || !safeEqualHex(given, room.rec.pinHash)) {
          return this.joinFailure(conn, 'bad_pin', 'Wrong or missing PIN');
        }
      }
      if (!dev) {
        let online = 0;
        for (const d of room.devices.values()) if (d.rec.role === 'listener' && !d.rec.banned && d.conn) online++;
        if (online >= this.cfg.maxDevices) {
          this.metrics.joins.inc({ result: 'full' });
          return this.fail(conn, 'room_full', `Room is full (max ${this.cfg.maxDevices} devices)`, WS_CLOSE.badRequest);
        }
        dev = this.newDevice(room, msg.deviceId, msg.name, 'listener', !room.rec.requireApproval);
        dev.rec.muted = room.rec.muteNew;
      }
    }

    // single socket per device: newest wins
    if (dev.conn && dev.conn !== conn) {
      this.fail(dev.conn, 'invalid', 'Opened on another tab or device', WS_CLOSE.replaced);
      this.detachConn(dev.conn, false);
    }
    dev.rec.name = msg.name;
    dev.rec.lastSeen = Date.now();
    dev.conn = conn;
    dev.offlineSince = null;
    dev.playState = 'idle';
    conn.room = room;
    conn.device = dev;
    room.idleSince = null;
    this.persistDevice(room, dev);
    this.metrics.joins.inc({ result: 'ok' });

    if (dev.rec.approved) this.sendJoined(room, dev);
    else this.send(conn, { t: 'pending' });

    this.broadcastRoom(room);
    this.markListDirty(room, true);
    void this.store.expire(room.code, ACTIVE_TTL_SEC).catch(() => undefined);
  }

  private async joinFailure(conn: Conn, code: ErrorCode, message: string): Promise<void> {
    this.metrics.joins.inc({ result: code });
    const misses = await this.store.hit(`joinfail:${conn.ip}`, 600);
    if (misses > 20 * this.cfg.rateScale) return this.fail(conn, 'rate_limited', 'Too many failed attempts', WS_CLOSE.rateLimited);
    this.fail(conn, code, message, WS_CLOSE.badRequest);
  }

  private newDevice(room: LiveRoom, id: string, name: string, role: Role, approved: boolean): LiveDevice {
    const dev: LiveDevice = {
      rec: {
        id,
        name,
        role,
        muted: false,
        volume: 1,
        offsetMs: 0,
        channel: 'stereo',
        approved,
        banned: false,
        joinedAt: Date.now(),
        lastSeen: Date.now(),
      },
      conn: null,
      playState: 'idle',
      rttMs: null,
      syncErrMs: null,
      reportAt: 0,
      offlineSince: null,
    };
    room.devices.set(id, dev);
    return dev;
  }

  private selfConfig(d: LiveDevice): SelfConfig {
    return { muted: d.rec.muted, volume: d.rec.volume, offsetMs: d.rec.offsetMs, channel: d.rec.channel };
  }

  private pushConfig(d: LiveDevice): void {
    if (d.conn) this.send(d.conn, { t: 'config', config: this.selfConfig(d) });
  }

  private sendJoined(room: LiveRoom, d: LiveDevice): void {
    if (!d.conn) return;
    this.send(d.conn, {
      t: 'joined',
      you: { ...this.selfConfig(d), deviceId: d.rec.id, role: d.rec.role, name: d.rec.name },
      room: room.state(),
      serverTime: hiresNow(),
    });
  }

  private ban(room: LiveRoom, target: LiveDevice): void {
    target.rec.banned = true;
    this.persistDevice(room, target);
    const c = target.conn;
    if (c) {
      this.send(c, { t: 'kicked' });
      this.detachConn(c, false);
      c.closed = true;
      c.ws.close(WS_CLOSE.kicked, 'kicked');
    }
    this.markListDirty(room, true);
  }

  // ---------------------------------------------------------------- relay

  onBinary(conn: Conn, data: Uint8Array): void {
    conn.lastSeen = Date.now();
    const room = conn.room;
    if (!room || !conn.device || conn.device.rec.role !== 'admin' || room.adminConn !== conn) {
      this.metrics.packetsDropped.inc({ reason: 'not_admin' });
      this.fail(conn, 'forbidden', 'Only the admin can send audio', WS_CLOSE.badRequest);
      return;
    }
    if (!conn.audioLimiter.take()) {
      this.metrics.packetsDropped.inc({ reason: 'rate' });
      return;
    }
    const header = peekPacketHeader(data);
    if (!header) {
      this.metrics.packetsDropped.inc({ reason: 'invalid' });
      return;
    }
    const stream = room.rec.stream;
    if (!stream.active || stream.streamId !== header.streamId) {
      this.metrics.packetsDropped.inc({ reason: 'inactive' });
      return;
    }
    for (const d of room.devices.values()) {
      const c = d.conn;
      if (!c || d.rec.role === 'admin') continue;
      if (d.rec.muted || !d.rec.approved) continue; // muted devices cost no bandwidth
      if (c.ws.readyState !== 1) continue;
      if (c.ws.bufferedAmount > MAX_SEND_QUEUE_BYTES) {
        this.metrics.packetsDropped.inc({ reason: 'backpressure' });
        continue;
      }
      c.ws.send(data, { binary: true });
      this.metrics.packetsRelayed.inc();
      this.metrics.bytesRelayed.inc(data.byteLength);
    }
  }

  // ----------------------------------------------------------- disconnect

  onClose(conn: Conn): void {
    conn.closed = true;
    this.detachConn(conn, true);
  }

  private detachConn(conn: Conn, announce: boolean): void {
    const room = conn.room;
    const dev = conn.device;
    if (!room || !dev || dev.conn !== conn) return;
    dev.conn = null;
    dev.offlineSince = Date.now();
    dev.playState = 'idle';
    dev.rec.lastSeen = Date.now();
    this.persistDevice(room, dev);
    if (room.adminConn === conn) {
      room.adminConn = null;
      if (room.rec.stream.active) {
        room.rec.stream = { ...room.rec.stream, active: false };
        this.persistRoom(room);
      }
      if (announce && !room.closed) {
        room.adminAwayTimer = setTimeout(() => void this.closeRoom(room, 'admin_left'), TIMING.adminGraceMs);
        room.adminAwayTimer.unref();
      }
      this.broadcastRoom(room);
    }
    if (announce) {
      this.markListDirty(room, true);
      if (room.connections().length === 0) {
        room.idleSince = Date.now();
        void this.store.expire(room.code, TIMING.emptyRoomMs / 1000).catch(() => undefined);
      }
    }
  }

  // -------------------------------------------------------- broadcasting

  private broadcastRoom(room: LiveRoom): void {
    const json = JSON.stringify({ t: 'room', room: room.state() } satisfies ServerMessage);
    for (const c of room.connections()) this.sendRaw(c, json);
  }

  private markListDirty(room: LiveRoom, soon = false): void {
    if (room.listTimer) return;
    const since = Date.now() - room.lastListAt;
    // plan: at most one device-list update per second
    const wait = Math.max(soon ? 0 : 250, TIMING.deviceListThrottleMs - since);
    room.listTimer = setTimeout(() => {
      room.listTimer = null;
      this.flushList(room);
    }, wait);
    room.listTimer.unref();
  }

  private qualityOf(d: LiveDevice, now: number): Quality {
    if (!d.conn || d.rec.role === 'admin') return d.rec.role === 'admin' && d.conn ? 'good' : 'unknown';
    if (d.playState === 'idle' && d.rttMs === null) return 'unknown';
    if (now - d.reportAt > 10_000) return 'poor';
    const rtt = d.rttMs ?? 0;
    const err = Math.abs(d.syncErrMs ?? 0);
    if (rtt < 80 && err < 15) return 'good';
    if (rtt < 200 && err < 40) return 'fair';
    return 'poor';
  }

  deviceList(room: LiveRoom): DeviceInfo[] {
    const now = Date.now();
    const out: DeviceInfo[] = [];
    for (const d of room.devices.values()) {
      if (d.rec.banned) continue;
      if (!d.conn && d.rec.role === 'listener' && d.offlineSince && now - d.offlineSince > TIMING.listenerGraceMs) continue;
      out.push({
        id: d.rec.id,
        name: d.rec.name,
        role: d.rec.role,
        status: d.conn ? (d.rec.approved ? 'online' : 'pending') : 'offline',
        muted: d.rec.muted,
        volume: d.rec.volume,
        offsetMs: d.rec.offsetMs,
        channel: d.rec.channel,
        playState: d.conn ? d.playState : 'idle',
        rttMs: d.rttMs,
        syncErrMs: d.syncErrMs,
        quality: this.qualityOf(d, now),
      });
    }
    out.sort((a, b) => (a.role === b.role ? 0 : a.role === 'admin' ? -1 : 1));
    return out;
  }

  private flushList(room: LiveRoom): void {
    if (room.closed) return;
    room.lastListAt = Date.now();
    const json = JSON.stringify({ t: 'devices', devices: this.deviceList(room) } satisfies ServerMessage);
    for (const c of room.connections()) {
      if (c.device?.rec.approved) this.sendRaw(c, json);
    }
  }

  // ------------------------------------------------------------- lifecycle

  private async ensureLive(code: string): Promise<LiveRoom | null> {
    const existing = this.rooms.get(code);
    if (existing) return existing;
    const inflight = this.loading.get(code);
    if (inflight) return inflight;
    const p = (async () => {
      const owner = await this.store.claimOwner(code, this.cfg.instanceId, this.cfg.instanceUrl, OWNER_TTL_MS);
      if (!owner.mine) throw new WrongNodeError(owner.url);
      const rec = await this.store.getRoom(code);
      if (!rec) {
        await this.store.releaseOwner(code, this.cfg.instanceId);
        return null;
      }
      const room = new LiveRoom(rec);
      for (const d of await this.store.listDevices(code)) {
        room.devices.set(d.id, {
          rec: d,
          conn: null,
          playState: 'idle',
          rttMs: null,
          syncErrMs: null,
          reportAt: 0,
          offlineSince: Date.now(),
        });
      }
      // a freshly-claimed room has no admin socket yet: stream can't be active
      room.rec.stream = { ...room.rec.stream, active: false };
      this.rooms.set(code, room);
      return room;
    })().finally(() => this.loading.delete(code));
    this.loading.set(code, p);
    return p;
  }

  async closeRoom(room: LiveRoom, reason: 'ended' | 'admin_left' | 'idle'): Promise<void> {
    if (room.closed) return;
    room.closed = true;
    if (room.adminAwayTimer) clearTimeout(room.adminAwayTimer);
    if (room.listTimer) clearTimeout(room.listTimer);
    const json = JSON.stringify({ t: 'closed', reason } satisfies ServerMessage);
    for (const c of room.connections()) {
      this.sendRaw(c, json);
      c.closed = true;
      c.ws.close(WS_CLOSE.closed, 'closed');
    }
    this.rooms.delete(room.code);
    await this.store.deleteRoom(room.code).catch((e) => this.log.error(e, 'deleteRoom failed'));
    await this.store.releaseOwner(room.code, this.cfg.instanceId).catch(() => undefined);
  }

  private async sweep(): Promise<void> {
    const now = Date.now();
    for (const room of [...this.rooms.values()]) {
      // owner heartbeat + keep TTL alive while anyone is connected
      const ok = await this.store.refreshOwner(room.code, this.cfg.instanceId, this.cfg.instanceUrl, OWNER_TTL_MS);
      if (!ok) {
        const o = await this.store.claimOwner(room.code, this.cfg.instanceId, this.cfg.instanceUrl, OWNER_TTL_MS);
        if (!o.mine) {
          this.log.warn({ code: room.code }, 'lost room ownership; dropping local copy');
          for (const c of room.connections()) {
            this.fail(c, 'wrong_node', 'Room moved', WS_CLOSE.wrongNode, { nodeUrl: o.url });
          }
          room.closed = true;
          this.rooms.delete(room.code);
          continue;
        }
      }
      const conns = room.connections();
      if (conns.length) {
        if (now - room.lastRefreshAt > 60_000) {
          room.lastRefreshAt = now;
          await this.store.expire(room.code, ACTIVE_TTL_SEC).catch(() => undefined);
        }
        // reap sockets that stopped talking (clients ping every 2s)
        for (const c of conns) {
          if (now - c.lastSeen > ADMIN_STALE_MS) {
            c.ws.terminate();
          }
        }
      } else if (room.idleSince && now - room.idleSince > TIMING.emptyRoomMs) {
        await this.closeRoom(room, 'idle');
        continue;
      }
      // listeners expiring from the visible list
      for (const d of room.devices.values()) {
        if (!d.conn && d.rec.role === 'listener' && d.offlineSince && now - d.offlineSince > TIMING.listenerGraceMs && now - d.offlineSince < TIMING.listenerGraceMs + SWEEP_MS * 2) {
          this.markListDirty(room);
        }
      }
    }
  }

  // ------------------------------------------------------------ persistence

  private persistRoom(room: LiveRoom): void {
    this.store.saveRoom(room.rec).catch((e) => this.log.error(e, 'saveRoom failed'));
  }
  private persistDevice(room: LiveRoom, d: LiveDevice): void {
    this.store.saveDevice(room.code, d.rec).catch((e) => this.log.error(e, 'saveDevice failed'));
  }

  async shutdown(): Promise<void> {
    if (this.sweeper) clearInterval(this.sweeper);
    for (const room of this.rooms.values()) {
      for (const c of room.connections()) {
        c.closed = true;
        c.ws.close(1012, 'restart'); // clients reconnect automatically
      }
      await this.store.releaseOwner(room.code, this.cfg.instanceId).catch(() => undefined);
    }
    this.rooms.clear();
  }

  /** Test/diagnostic helper. */
  liveRoom(code: string): LiveRoom | undefined {
    return this.rooms.get(code);
  }
}
