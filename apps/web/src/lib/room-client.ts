import {
  ClockEstimator,
  SYNC,
  decodeAudioPacket,
  hiresNow,
  type ClientMessage,
  type DeviceInfo,
  type PlayState,
  type Role,
  type RoomState,
  type SelfConfig,
  type ServerMessage,
} from '@syncwave/shared';
import { createDecoder, type PacketDecoder } from './audio/decoder';
import { KeepAlive } from './audio/platform';
import { SyncPlayer } from './audio/player';

export interface NetSim {
  delayMs: number;
  jitterMs: number;
  lossPct: number;
}

export function parseNetSim(search: string): NetSim | undefined {
  const raw = new URLSearchParams(search).get('netsim');
  if (!raw) return undefined;
  const o: NetSim = { delayMs: 0, jitterMs: 0, lossPct: 0 };
  for (const part of raw.split(',')) {
    const [k, v] = part.split(':');
    const n = Number(v);
    if (!Number.isFinite(n)) continue;
    if (k === 'delay') o.delayMs = n;
    if (k === 'jitter') o.jitterMs = n;
    if (k === 'loss') o.lossPct = n;
  }
  return o;
}

export interface RoomClientOptions {
  code: string;
  role: Role;
  deviceId: string;
  name: string;
  wsUrl: string;
  adminKey?: string;
  pin?: string;
  netsim?: NetSim;
  forceWasmDecoder?: boolean;
  /** Called after every successful (re)join. */
  onJoined?: (client: RoomClient) => void;
}

export interface FatalInfo {
  code: string;
  message: string;
}

export interface ClientState {
  conn: 'connecting' | 'open' | 'reconnecting' | 'ended';
  joined: boolean;
  pending: boolean;
  fatal: FatalInfo | null;
  you: { deviceId: string; role: Role; name: string } | null;
  self: SelfConfig;
  room: RoomState | null;
  devices: DeviceInfo[];
  clockReady: boolean;
  rttMs: number;
  audioStarted: boolean;
  playState: PlayState;
  syncErrMs: number;
  bufferMs: number;
  jumps: number;
  lateDropped: number;
  decoder: 'webcodecs' | 'wasm' | null;
  /** set when admin control was handed to this device */
  newAdminKey: string | null;
  /** set when this admin handed control to someone else */
  demoted: boolean;
  /** latest beep request (calibration), consumed by UI if needed */
  lastError: string | null;
}

const FATAL_CODES = new Set(['not_found', 'bad_pin', 'bad_key', 'room_full', 'kicked', 'rate_limited']);

const initial = (): ClientState => ({
  conn: 'connecting',
  joined: false,
  pending: false,
  fatal: null,
  you: null,
  self: { muted: false, volume: 1, offsetMs: 0, channel: 'stereo' },
  room: null,
  devices: [],
  clockReady: false,
  rttMs: 0,
  audioStarted: false,
  playState: 'idle',
  syncErrMs: 0,
  bufferMs: 0,
  jumps: 0,
  lateDropped: 0,
  decoder: null,
  newAdminKey: null,
  demoted: false,
  lastError: null,
});

type Listener = () => void;
type BeepHandler = (runId: string, playAt: number) => void;

export class RoomClient {
  readonly clock = new ClockEstimator();
  readonly player = new SyncPlayer(() => this.clock.offset);
  private keepAlive = new KeepAlive();
  private state: ClientState = initial();
  private listeners = new Set<Listener>();
  private ws: WebSocket | null = null;
  private attempt = 0;
  private ended = false;
  private wsUrl: string;
  private timers = new Set<ReturnType<typeof setTimeout> | ReturnType<typeof setInterval>>();
  private decoder: PacketDecoder | null = null;
  private decoderKey = '';
  private decoderLoading = false;
  private pendingBeep: BeepHandler | null = null;
  private simRelease = 0;

  constructor(private readonly opts: RoomClientOptions) {
    this.wsUrl = opts.wsUrl;
  }

  /** Debug/test hook (exposed as window.__sw with ?debug): drop the socket to exercise auto-reconnect. */
  debugDrop(): void {
    this.ws?.close(4999, 'debug drop');
  }

  // ---------------------------------------------------------- store api

  subscribe = (l: Listener): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  getSnapshot = (): ClientState => this.state;

  private set(patch: Partial<ClientState>): void {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  onBeep(h: BeepHandler | null): void {
    this.pendingBeep = h;
  }

  get serverNow(): number {
    return hiresNow() + this.clock.offset;
  }

  // ----------------------------------------------------------- lifecycle

  connect(): void {
    if (this.ended) return;
    this.set({ conn: this.attempt === 0 ? 'connecting' : 'reconnecting' });
    const ws = new WebSocket(this.wsUrl);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.set({ conn: 'open' });
      const join: ClientMessage = {
        t: 'join',
        code: this.opts.code,
        deviceId: this.opts.deviceId,
        name: this.opts.name,
        role: this.opts.role,
        ...(this.opts.adminKey ? { adminKey: this.opts.adminKey } : {}),
        ...(this.opts.pin ? { pin: this.opts.pin } : {}),
      };
      ws.send(JSON.stringify(join));
      this.startClockSync(ws);
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') this.onText(JSON.parse(ev.data) as ServerMessage);
      else this.onAudio(ev.data as ArrayBuffer);
    };
    ws.onclose = (ev) => {
      this.stopClockSync();
      if (this.ws === ws) this.ws = null;
      this.set({ joined: false });
      if (this.ended) return;
      if (ev.code === 4009 && !this.state.fatal) {
        this.fatal({ code: 'replaced', message: 'This room was opened on another tab or device.' });
        return;
      }
      if (this.state.fatal) return;
      const delay = Math.min(8000, 500 * 2 ** this.attempt) + Math.random() * 300;
      this.attempt++;
      this.set({ conn: 'reconnecting' });
      this.later(() => this.connect(), delay);
    };
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  private fatal(f: FatalInfo): void {
    this.set({ fatal: f, conn: 'ended', joined: false });
    this.cleanupTimers();
    this.player.resync();
  }

  /** User gesture required (browser autoplay policy). */
  async startAudio(): Promise<void> {
    await this.player.start();
    await this.keepAlive.start();
    this.applySelf(this.state.self);
    this.player.setDelay(this.state.room?.delayMs ?? 600);
    this.player.setStreamActive(!!this.state.room?.stream.active);
    this.startStatsTimer();
    this.set({ audioStarted: true });
  }

  disconnect(): void {
    this.ended = true;
    this.cleanupTimers();
    this.ws?.close(1000, 'bye');
    this.ws = null;
    this.decoder?.close();
    this.decoder = null;
    this.keepAlive.stop();
    void this.player.close();
    this.set({ conn: 'ended', joined: false, audioStarted: false });
  }

  // -------------------------------------------------------------- sending

  send(msg: ClientMessage): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  /** Admin: send an encoded audio packet. Drops (never queues) when the socket is congested. */
  sendBinary(data: Uint8Array): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 512 * 1024) return false;
    ws.send(data as unknown as ArrayBuffer);
    return true;
  }

  setOffset(ms: number): void {
    const offsetMs = Math.max(-1000, Math.min(1000, Math.round(ms)));
    this.player.setOffset(offsetMs);
    this.set({ self: { ...this.state.self, offsetMs } });
    this.send({ t: 'setSelf', offsetMs });
    saveOffset(offsetMs);
  }

  // ---------------------------------------------------------------- inbound

  private applySelf(c: SelfConfig): void {
    this.player.setMuted(c.muted);
    this.player.setVolume(c.volume);
    this.player.setOffset(c.offsetMs);
    this.player.setChannel(c.channel);
  }

  private onText(msg: ServerMessage): void {
    switch (msg.t) {
      case 'pong': {
        this.clock.addSample(msg.c, msg.s, hiresNow());
        this.set({ clockReady: this.clock.ready, rttMs: Math.round(this.clock.rtt) });
        break;
      }
      case 'joined': {
        this.set({
          joined: true,
          pending: false,
          you: { deviceId: msg.you.deviceId, role: msg.you.role, name: msg.you.name },
          self: { muted: msg.you.muted, volume: msg.you.volume, offsetMs: msg.you.offsetMs, channel: msg.you.channel },
          room: msg.room,
        });
        // Output latency belongs to the device (e.g. its Bluetooth speaker), so remember the
        // adjustment across rooms and reloads unless the host already set one.
        const saved = loadOffset();
        if (saved !== 0 && msg.you.offsetMs === 0 && msg.you.role === 'listener') {
          this.setOffset(saved);
        } else {
          this.applySelf(this.state.self);
        }
        this.player.setDelay(msg.room.delayMs);
        this.player.setStreamActive(msg.room.stream.active);
        this.opts.onJoined?.(this);
        break;
      }
      case 'pending':
        this.set({ pending: true, joined: false });
        break;
      case 'room': {
        const prev = this.state.room;
        this.set({ room: msg.room });
        this.player.setDelay(msg.room.delayMs);
        this.player.setStreamActive(msg.room.stream.active);
        if (!prev || prev.stream.streamId !== msg.room.stream.streamId || prev.stream.active !== msg.room.stream.active) {
          this.resetDecoder();
        }
        break;
      }
      case 'devices':
        this.set({ devices: msg.devices });
        break;
      case 'config':
        this.set({ self: msg.config });
        this.applySelf(msg.config);
        break;
      case 'kicked':
        this.fatal({ code: 'kicked', message: 'The host removed this device from the room.' });
        break;
      case 'closed':
        this.fatal({
          code: 'closed',
          message:
            msg.reason === 'ended'
              ? 'The host ended the room.'
              : msg.reason === 'admin_left'
                ? 'The host left and did not come back, so the room was closed.'
                : 'The room was idle and has been closed.',
        });
        break;
      case 'error': {
        if (msg.code === 'wrong_node' && msg.nodeUrl) {
          this.wsUrl = msg.nodeUrl.replace(/^http/, 'ws').replace(/\/+$/, '') + (msg.nodeUrl.endsWith('/ws') ? '' : '/ws');
          break; // onclose will reconnect there
        }
        this.set({ lastError: msg.message });
        if (FATAL_CODES.has(msg.code)) this.fatal({ code: msg.code, message: msg.message });
        break;
      }
      case 'beep':
        this.pendingBeep?.(msg.runId, msg.playAt);
        break;
      case 'adminKey':
        this.set({ newAdminKey: msg.adminKey });
        break;
      case 'demoted':
        this.set({ demoted: true });
        break;
    }
  }

  private onAudio(buf: ArrayBuffer): void {
    const sim = this.opts.netsim;
    if (!sim) return this.processAudio(buf);
    if (Math.random() * 100 < sim.lossPct) return;
    // TCP never reorders: jitter shows up as head-of-line blocking, so releases are monotonic
    // and drained from one ordered queue (independent timers could fire out of order).
    const release = Math.max(this.simRelease, performance.now() + sim.delayMs + Math.random() * sim.jitterMs);
    this.simRelease = release;
    this.simQueue.push({ release, buf });
    this.pumpSim();
  }

  private simQueue: { release: number; buf: ArrayBuffer }[] = [];
  private simTimer: ReturnType<typeof setTimeout> | null = null;
  private pumpSim(): void {
    if (this.simTimer) return;
    const run = () => {
      this.simTimer = null;
      const now = performance.now();
      while (this.simQueue.length && this.simQueue[0]!.release <= now) this.processAudio(this.simQueue.shift()!.buf);
      if (this.simQueue.length && !this.ended) {
        this.simTimer = setTimeout(run, Math.max(0, this.simQueue[0]!.release - performance.now()));
      }
    };
    this.simTimer = setTimeout(run, Math.max(0, this.simQueue[0]!.release - performance.now()));
  }

  private processAudio(buf: ArrayBuffer): void {
    if (!this.player.started || this.state.self.muted || this.ended) return;
    const pkt = decodeAudioPacket(new Uint8Array(buf));
    if (!pkt) return;
    const { header, payload } = pkt;
    const key = `${header.streamId}:${header.sampleRate}:${header.channels}`;
    if (key !== this.decoderKey || (!this.decoder && !this.decoderLoading)) {
      this.decoderKey = key;
      this.decoder?.close();
      this.decoder = null;
      this.decoderLoading = true;
      void createDecoder(
        header.sampleRate,
        header.channels,
        (t, chans, sr) => this.player.pushPcm(t, chans, sr),
        this.opts.forceWasmDecoder,
      )
        .then((d) => {
          if (this.decoderKey !== key || this.ended) return d.close();
          this.decoder = d;
          this.set({ decoder: d.kind });
        })
        .catch(() => this.set({ lastError: 'Could not start the audio decoder.' }))
        .finally(() => (this.decoderLoading = false));
      return;
    }
    try {
      this.decoder?.decode(payload, header.sequence, header.captureTime);
    } catch {
      // corrupt packet / closed decoder: rebuild on next packet
      this.resetDecoder();
    }
  }

  private resetDecoder(): void {
    this.decoder?.close();
    this.decoder = null;
    this.decoderKey = '';
    this.player.resync();
  }

  // ------------------------------------------------------------------ timers

  private later(fn: () => void, ms: number): void {
    const id = setTimeout(() => {
      this.timers.delete(id);
      fn();
    }, ms);
    this.timers.add(id);
  }

  private clockTimer: ReturnType<typeof setInterval> | null = null;
  private startClockSync(ws: WebSocket): void {
    this.stopClockSync();
    const ping = () => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'ping', c: hiresNow() } satisfies ClientMessage));
    };
    for (let i = 0; i < SYNC.initialPings; i++) this.later(ping, i * SYNC.initialPingGapMs);
    this.later(() => {
      this.clockTimer = setInterval(ping, SYNC.pingIntervalMs);
      this.timers.add(this.clockTimer);
    }, SYNC.initialPings * SYNC.initialPingGapMs);
  }
  private stopClockSync(): void {
    if (this.clockTimer) {
      clearInterval(this.clockTimer);
      this.timers.delete(this.clockTimer);
      this.clockTimer = null;
    }
  }

  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private lastReport = 0;
  private startStatsTimer(): void {
    if (this.statsTimer) return;
    this.statsTimer = setInterval(() => {
      const s = this.player.stats();
      const cur = this.state;
      if (
        s.state !== cur.playState ||
        Math.abs(s.syncErrMs - cur.syncErrMs) > 0.5 ||
        Math.abs(s.bufferMs - cur.bufferMs) > 20 ||
        s.jumps !== cur.jumps ||
        s.lateDropped !== cur.lateDropped
      ) {
        this.set({ playState: s.state, syncErrMs: s.syncErrMs, bufferMs: s.bufferMs, jumps: s.jumps, lateDropped: s.lateDropped });
      }
      const now = performance.now();
      if (cur.joined && now - this.lastReport >= 1000) {
        this.lastReport = now;
        this.send({
          t: 'report',
          state: s.state,
          rttMs: Math.round(this.clock.rtt),
          syncErrMs: Math.round(s.syncErrMs * 10) / 10,
        });
      }
    }, 250);
    this.timers.add(this.statsTimer);
  }

  private cleanupTimers(): void {
    for (const t of this.timers) {
      clearTimeout(t as ReturnType<typeof setTimeout>);
      clearInterval(t as ReturnType<typeof setInterval>);
    }
    this.timers.clear();
    this.clockTimer = null;
    this.statsTimer = null;
  }
}

/** With ?debug in the URL, expose the client for end-to-end tests. */
export function exposeDebug(c: RoomClient): void {
  if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debug')) {
    (window as unknown as { __sw?: RoomClient }).__sw = c;
  }
}

const OFFSET_KEY = 'sw.offsetMs';
function loadOffset(): number {
  try {
    const v = Number(localStorage.getItem(OFFSET_KEY));
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}
function saveOffset(v: number): void {
  try {
    localStorage.setItem(OFFSET_KEY, String(v));
  } catch {
    /* storage unavailable */
  }
}
