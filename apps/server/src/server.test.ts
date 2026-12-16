import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { FastifyInstance } from 'fastify';
import {
  PACKET_TYPE_OPUS,
  encodeAudioPacket,
  type CreateRoomResponse,
  type ServerMessage,
} from '@syncwave/shared';
import { buildApp } from './app';
import { loadConfig } from './config';
import { MemoryStore } from './store';
import type { Hub } from './hub';

let app: FastifyInstance;
let hub: Hub;
let base: string;
let ws: string;
const store = new MemoryStore();

beforeAll(async () => {
  const cfg = loadConfig({ STORE: 'memory', LOG_LEVEL: 'silent', MAX_DEVICES: '3', RATE_LIMIT_SCALE: '1000', INSTANCE_ID: 'node-a', INSTANCE_URL: 'ws://a' } as NodeJS.ProcessEnv);
  ({ app, hub } = await buildApp(cfg, store));
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
  ws = `ws://127.0.0.1:${addr.port}/ws`;
});
afterAll(async () => {
  await hub.shutdown();
  await app.close();
});

class TC {
  sock: WebSocket;
  msgs: ServerMessage[] = [];
  bin: Buffer[] = [];
  closeCode: number | null = null;
  constructor() {
    this.sock = new WebSocket(ws);
    this.sock.on('message', (d, isBin) => {
      if (isBin) this.bin.push(d as Buffer);
      else this.msgs.push(JSON.parse(d.toString()));
    });
    this.sock.on('close', (c) => (this.closeCode = c));
  }
  open() {
    return new Promise<void>((res) => (this.sock.readyState === 1 ? res() : this.sock.once('open', () => res())));
  }
  send(m: object) {
    this.sock.send(JSON.stringify(m));
  }
  async waitFor<T extends ServerMessage['t']>(t: T, timeout = 3000): Promise<Extract<ServerMessage, { t: T }>> {
    const start = Date.now();
    for (;;) {
      const i = this.msgs.findIndex((m) => m.t === t);
      if (i >= 0) return this.msgs.splice(i, 1)[0] as Extract<ServerMessage, { t: T }>;
      if (Date.now() - start > timeout) throw new Error(`timeout waiting for ${t}; got ${this.msgs.map((m) => m.t)}`);
      await new Promise((r) => setTimeout(r, 15));
    }
  }
  async waitClose(timeout = 3000) {
    const start = Date.now();
    while (this.closeCode === null) {
      if (Date.now() - start > timeout) throw new Error('timeout waiting for close');
      await new Promise((r) => setTimeout(r, 15));
    }
    return this.closeCode;
  }
  close() {
    this.sock.close();
  }
}

const createRoom = async (body: object = {}): Promise<CreateRoomResponse> => {
  const r = await fetch(`${base}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(r.status).toBe(200);
  return r.json() as Promise<CreateRoomResponse>;
};

async function joinAdmin(room: CreateRoomResponse, deviceId = 'admin-device-1') {
  const c = new TC();
  await c.open();
  c.send({ t: 'join', code: room.code, deviceId, name: 'Laptop', role: 'admin', adminKey: room.adminKey });
  const joined = await c.waitFor('joined');
  return { c, joined };
}
async function joinListener(code: string, deviceId: string, extra: object = {}) {
  const c = new TC();
  await c.open();
  c.send({ t: 'join', code, deviceId, name: `Phone ${deviceId.slice(-2)}`, role: 'listener', ...extra });
  return c;
}
const packet = (streamId: number, seq: number) =>
  encodeAudioPacket(
    { type: PACKET_TYPE_OPUS, streamId, sequence: seq, captureTime: Date.now(), sampleRate: 48000, channels: 2 },
    new Uint8Array(60).fill(seq & 255),
  );

describe('rooms over HTTP', () => {
  it('creates a room with a 5-char code and a 128-bit admin key', async () => {
    const room = await createRoom();
    expect(room.code).toMatch(/^[2-9A-HJ-NP-Z]{5}$/);
    expect(Buffer.from(room.adminKey, 'base64url')).toHaveLength(16);
    const info = await (await fetch(`${base}/api/rooms/${room.code}`)).json();
    expect(info).toMatchObject({ code: room.code, hasPin: false, adminOnline: false, streaming: false });
  });
  it('404s unknown rooms and validates input', async () => {
    expect((await fetch(`${base}/api/rooms/ZZZZZ`)).status).toBe(404);
    const bad = await fetch(`${base}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin: 'abc' }) });
    expect(bad.status).toBe(400);
  });
  it('exposes prometheus metrics', async () => {
    const text = await (await fetch(`${base}/metrics`)).text();
    expect(text).toContain('syncwave_rooms');
    expect(text).toContain('syncwave_packets_relayed_total');
  });
});

describe('admin/listener flows', () => {
  it('rejects a wrong admin key and unknown rooms', async () => {
    const room = await createRoom();
    const c = new TC();
    await c.open();
    c.send({ t: 'join', code: room.code, deviceId: 'admin-device-x', name: 'x', role: 'admin', adminKey: 'nope' });
    expect((await c.waitFor('error')).code).toBe('bad_key');
    const d = new TC();
    await d.open();
    d.send({ t: 'join', code: 'ZZZZZ', deviceId: 'listener-0001', name: 'x', role: 'listener' });
    expect((await d.waitFor('error')).code).toBe('not_found');
  });

  it('relays audio to unmuted listeners only, with bytes untouched', async () => {
    const room = await createRoom();
    const { c: admin } = await joinAdmin(room);
    const a = await joinListener(room.code, 'listener-aaaa');
    const b = await joinListener(room.code, 'listener-bbbb');
    await a.waitFor('joined');
    await b.waitFor('joined');
    admin.send({ t: 'stream', active: true, streamId: 7, sampleRate: 48000, channels: 2 });
    await a.waitFor('room');

    admin.send({ t: 'mute', deviceId: 'listener-bbbb', muted: true });
    expect((await b.waitFor('config')).config.muted).toBe(true);

    const p = packet(7, 1);
    admin.sock.send(p);
    await new Promise((r) => setTimeout(r, 150));
    expect(a.bin).toHaveLength(1);
    expect(Buffer.compare(a.bin[0]!, Buffer.from(p))).toBe(0);
    expect(b.bin).toHaveLength(0); // muted → no bandwidth

    admin.send({ t: 'mute', deviceId: 'listener-bbbb', muted: false });
    await b.waitFor('config');
    admin.sock.send(packet(7, 2));
    admin.sock.send(packet(9, 3)); // wrong streamId is dropped
    await new Promise((r) => setTimeout(r, 150));
    expect(b.bin).toHaveLength(1);
    expect(a.bin).toHaveLength(2);
    [admin, a, b].forEach((x) => x.close());
  });

  it('muteAll mutes everyone else and new joiners; unmute reverses it', async () => {
    const room = await createRoom();
    const { c: admin } = await joinAdmin(room);
    const a = await joinListener(room.code, 'listener-aaaa');
    await a.waitFor('joined');
    admin.send({ t: 'muteAll', muted: true });
    expect((await a.waitFor('config')).config.muted).toBe(true);
    const late = await joinListener(room.code, 'listener-late1');
    expect((await late.waitFor('joined')).you.muted).toBe(true);
    admin.send({ t: 'muteAll', muted: false });
    expect((await a.waitFor('config')).config.muted).toBe(false);
    [admin, a, late].forEach((x) => x.close());
  });

  it('keeps mute/volume/offset across a reconnect', async () => {
    const room = await createRoom();
    const { c: admin } = await joinAdmin(room);
    const a = await joinListener(room.code, 'listener-keep1');
    await a.waitFor('joined');
    admin.send({ t: 'mute', deviceId: 'listener-keep1', muted: true });
    admin.send({ t: 'setDevice', deviceId: 'listener-keep1', volume: 0.4, offsetMs: -35, channel: 'left' });
    await a.waitFor('config');
    a.close();
    await a.waitClose();
    const again = await joinListener(room.code, 'listener-keep1');
    const j = await again.waitFor('joined');
    expect(j.you).toMatchObject({ muted: true, volume: 0.4, offsetMs: -35, channel: 'left' });
    [admin, again].forEach((x) => x.close());
  });

  it('only the admin may run admin actions or send audio', async () => {
    const room = await createRoom();
    const { c: admin } = await joinAdmin(room);
    const l = await joinListener(room.code, 'listener-evil1');
    await l.waitFor('joined');
    l.send({ t: 'muteAll', muted: true });
    expect((await l.waitFor('error')).code).toBe('forbidden');
    l.send({ t: 'setDelay', delayMs: 100 });
    expect((await l.waitFor('error')).code).toBe('forbidden');
    admin.send({ t: 'stream', active: true, streamId: 1, sampleRate: 48000, channels: 2 });
    await l.waitFor('room');
    l.sock.send(packet(1, 1));
    expect(await l.waitClose()).toBe(4000);
    admin.close();
  });

  it('kicked devices are removed and cannot rejoin', async () => {
    const room = await createRoom();
    const { c: admin } = await joinAdmin(room);
    const l = await joinListener(room.code, 'listener-kick1');
    await l.waitFor('joined');
    admin.send({ t: 'kick', deviceId: 'listener-kick1' });
    await l.waitFor('kicked');
    expect(await l.waitClose()).toBe(4003);
    const again = await joinListener(room.code, 'listener-kick1');
    expect((await again.waitFor('error')).code).toBe('kicked');
    admin.close();
  });

  it('enforces PIN, approval and the device cap', async () => {
    const room = await createRoom({ pin: '1234', requireApproval: true });
    const { c: admin } = await joinAdmin(room);
    const noPin = await joinListener(room.code, 'listener-pin01');
    expect((await noPin.waitFor('error')).code).toBe('bad_pin');
    const ok = await joinListener(room.code, 'listener-pin02', { pin: '1234' });
    await ok.waitFor('pending');
    admin.send({ t: 'stream', active: true, streamId: 3, sampleRate: 48000, channels: 2 });
    admin.sock.send(packet(3, 1));
    await new Promise((r) => setTimeout(r, 100));
    expect(ok.bin).toHaveLength(0); // pending devices get no audio
    admin.send({ t: 'approve', deviceId: 'listener-pin02', allow: true });
    await ok.waitFor('joined');
    admin.sock.send(packet(3, 2));
    await new Promise((r) => setTimeout(r, 100));
    expect(ok.bin).toHaveLength(1);

    const open = await createRoom();
    const { c: admin2 } = await joinAdmin(open);
    const ls = [] as TC[];
    for (let i = 0; i < 3; i++) {
      const l = await joinListener(open.code, `listener-cap${i}xx`);
      await l.waitFor('joined');
      ls.push(l);
    }
    const over = await joinListener(open.code, 'listener-cap9xx');
    expect((await over.waitFor('error')).code).toBe('room_full');
    [admin, ok, admin2, ...ls].forEach((x) => x.close());
  });

  it('broadcasts a throttled device list that includes quality reports', async () => {
    const room = await createRoom();
    const { c: admin } = await joinAdmin(room);
    const l = await joinListener(room.code, 'listener-list1');
    await l.waitFor('joined');
    l.send({ t: 'report', state: 'playing', rttMs: 30, syncErrMs: 3 });
    let list = await admin.waitFor('devices');
    for (let i = 0; i < 5 && !list.devices.find((d) => d.id === 'listener-list1' && d.playState === 'playing'); i++) {
      list = await admin.waitFor('devices', 3000);
    }
    const dev = list.devices.find((d) => d.id === 'listener-list1')!;
    expect(dev).toMatchObject({ playState: 'playing', quality: 'good', status: 'online' });
    expect(list.devices[0]!.role).toBe('admin');
    [admin, l].forEach((x) => x.close());
  });

  it('answers clock pings with server time', async () => {
    const room = await createRoom();
    const l = await joinListener(room.code, 'listener-ping1');
    await l.waitFor('error').catch(() => undefined); // not joined: admin only room w/o admin is fine, listener joins
    l.send({ t: 'ping', c: 42 });
    const pong = await l.waitFor('pong');
    expect(pong.c).toBe(42);
    expect(pong.s).toBeGreaterThan(1e12);
    l.close();
  });

  it('transfers admin control to another device', async () => {
    const room = await createRoom();
    const { c: admin } = await joinAdmin(room);
    const l = await joinListener(room.code, 'listener-next1');
    await l.waitFor('joined');
    admin.send({ t: 'transfer', deviceId: 'listener-next1' });
    const key = await l.waitFor('adminKey');
    await admin.waitFor('demoted');
    expect(key.adminKey).not.toBe(room.adminKey);
    const old = new TC();
    await old.open();
    old.send({ t: 'join', code: room.code, deviceId: 'admin-device-1', name: 'old', role: 'admin', adminKey: room.adminKey });
    expect((await old.waitFor('error')).code).toBe('bad_key');
    [admin, l].forEach((x) => x.close());
  });

  it('a newer admin session replaces the old one', async () => {
    const room = await createRoom();
    const { c: first } = await joinAdmin(room);
    const { c: second } = await joinAdmin(room, 'admin-device-2');
    expect(await first.waitClose()).toBe(4009);
    second.close();
  });

  it('endRoom closes everyone and deletes the room', async () => {
    const room = await createRoom();
    const { c: admin } = await joinAdmin(room);
    const l = await joinListener(room.code, 'listener-end01');
    await l.waitFor('joined');
    admin.send({ t: 'endRoom' });
    expect((await l.waitFor('closed')).reason).toBe('ended');
    await l.waitClose();
    expect((await fetch(`${base}/api/rooms/${room.code}`)).status).toBe(404);
  });
});

describe('multi-node ownership', () => {
  it('redirects joins to the node that owns the room', async () => {
    // second node sharing the same store
    const cfgB = loadConfig({ STORE: 'memory', LOG_LEVEL: 'silent', RATE_LIMIT_SCALE: '1000', INSTANCE_ID: 'node-b', INSTANCE_URL: 'ws://b' } as NodeJS.ProcessEnv);
    const { app: appB, hub: hubB } = await buildApp(cfgB, store);
    await appB.listen({ port: 0, host: '127.0.0.1' });
    const portB = (appB.server.address() as { port: number }).port;
    const room = await createRoom();
    const { c: admin } = await joinAdmin(room); // node-a claims ownership
    const c = new WebSocket(`ws://127.0.0.1:${portB}/ws`);
    const err = await new Promise<ServerMessage>((res) => {
      c.on('open', () => c.send(JSON.stringify({ t: 'join', code: room.code, deviceId: 'listener-node1', name: 'x', role: 'listener' })));
      c.on('message', (d) => res(JSON.parse(d.toString())));
    });
    expect(err).toMatchObject({ t: 'error', code: 'wrong_node', nodeUrl: 'ws://a' });
    admin.close();
    await hubB.shutdown();
    await appB.close();
  });
});
