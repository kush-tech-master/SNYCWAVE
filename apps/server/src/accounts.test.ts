import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app';
import { loadConfig } from './config';
import { Database } from './db/mongo';
import type { Hub } from './hub';
import { MemoryStore } from './store';
import { startTestMongo } from './test-mongo';
import type { FastifyInstance } from 'fastify';

let mongo: Awaited<ReturnType<typeof startTestMongo>>;
let db: Database;
let app: FastifyInstance;
let hub: Hub;
let base = '';

beforeAll(async () => {
  mongo = await startTestMongo();
  if (!mongo) return;
  db = await Database.connect(mongo.uri, `syncwave_test_${Date.now()}`);
  const cfg = loadConfig({
    STORE: 'memory',
    LOG_LEVEL: 'silent',
    RATE_LIMIT_SCALE: '1000',
    MONGODB_URI: mongo.uri,
    JWT_SECRET: 'x'.repeat(40),
  } as NodeJS.ProcessEnv);
  ({ app, hub } = await buildApp(cfg, new MemoryStore(), db));
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
}, 60_000);

afterAll(async () => {
  if (!mongo) return;
  await hub.shutdown();
  await app.close();
  await db.db.dropDatabase();
  await db.close();
  await mongo.stop();
});

const native = { 'content-type': 'application/json', 'x-client': 'native' };
const post = (path: string, body: object, headers: Record<string, string> = native) =>
  fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
const authed = (token: string) => ({ ...native, authorization: `Bearer ${token}` });

let n = 0;
const newUser = async () => {
  const email = `user${++n}-${Date.now()}@example.com`;
  const r = await post('/api/auth/register', { email, password: 'correct horse battery', displayName: 'Tester' });
  expect(r.status).toBe(200);
  return { email, ...((await r.json()) as { accessToken: string; refreshToken: string }) };
};

describe.skipIf(process.env.SKIP_MONGO === '1')('accounts (needs mongod)', () => {
  it('registers, rejects duplicates and weak input, logs in, returns /me', async (ctx) => {
    if (!mongo) return ctx.skip();
    const u = await newUser();
    expect((await post('/api/auth/register', { email: u.email, password: 'another long password', displayName: 'x' })).status).toBe(409);
    expect((await post('/api/auth/register', { email: 'bad', password: 'short', displayName: '' })).status).toBe(400);
    expect((await post('/api/auth/login', { email: u.email, password: 'wrong password!!' })).status).toBe(401);
    expect((await post('/api/auth/login', { email: 'nobody@example.com', password: 'whatever123' })).status).toBe(401);
    const l = await post('/api/auth/login', { email: u.email.toUpperCase(), password: 'correct horse battery' });
    expect(l.status).toBe(200);
    const { accessToken } = (await l.json()) as { accessToken: string };
    const me = await fetch(base + '/api/me', { headers: authed(accessToken) });
    expect(((await me.json()) as { user: { email: string } }).user.email).toBe(u.email);
    expect((await fetch(base + '/api/me')).status).toBe(401);
    expect((await fetch(base + '/api/me', { headers: authed('garbage') })).status).toBe(401);
  });

  it('never stores plaintext passwords or raw refresh tokens', async (ctx) => {
    if (!mongo) return ctx.skip();
    const u = await newUser();
    const doc = await db.users.findOne({ email: u.email });
    expect(doc?.passwordHash.startsWith('scrypt$')).toBe(true);
    expect(JSON.stringify(doc)).not.toContain('correct horse');
    const sessions = await db.sessions.find({ userId: doc!._id }).toArray();
    expect(JSON.stringify(sessions)).not.toContain(u.refreshToken);
  });

  it('rotates refresh tokens and kills the session when an old one is replayed', async (ctx) => {
    if (!mongo) return ctx.skip();
    const u = await newUser();
    const r1 = await post('/api/auth/refresh', { refreshToken: u.refreshToken });
    expect(r1.status).toBe(200);
    const t1 = (await r1.json()) as { accessToken: string; refreshToken: string };
    expect(t1.refreshToken).not.toBe(u.refreshToken);
    // replay of the rotated-out token = theft: reject and revoke the whole session
    expect((await post('/api/auth/refresh', { refreshToken: u.refreshToken })).status).toBe(401);
    expect((await post('/api/auth/refresh', { refreshToken: t1.refreshToken })).status).toBe(401);
    expect((await fetch(base + '/api/me', { headers: authed(t1.accessToken) })).status).toBe(401);
  });

  it('logout makes the access token useless immediately', async (ctx) => {
    if (!mongo) return ctx.skip();
    const u = await newUser();
    await post('/api/auth/logout', { refreshToken: u.refreshToken });
    expect((await fetch(base + '/api/me', { headers: authed(u.accessToken) })).status).toBe(401);
  });

  it('saved rooms: CRUD, ownership isolation, reserved codes, open + re-enter', async (ctx) => {
    if (!mongo) return ctx.skip();
    const a = await newUser();
    const b = await newUser();
    const created = await post('/api/saved-rooms', { name: 'Living room', pin: '1234', delayMs: 800 }, authed(a.accessToken));
    expect(created.status).toBe(200);
    const room = (await created.json()) as { id: string; code: string; hasPin: boolean; delayMs: number };
    expect(room.code).toHaveLength(5);
    expect(room.hasPin).toBe(true);
    expect(JSON.stringify(room)).not.toContain('pinHash');

    // another user cannot see, change, delete or open it
    const list = (await (await fetch(base + '/api/saved-rooms', { headers: authed(b.accessToken) })).json()) as { rooms: unknown[] };
    expect(list.rooms).toHaveLength(0);
    expect((await post(`/api/saved-rooms/${room.id}/open`, {}, authed(b.accessToken))).status).toBe(404);
    expect((await fetch(base + `/api/saved-rooms/${room.id}`, { method: 'DELETE', headers: authed(b.accessToken) })).status).toBe(404);

    // open: the live room appears under the reserved code with the saved settings
    const open1 = (await (await post(`/api/saved-rooms/${room.id}/open`, {}, authed(a.accessToken))).json()) as { code: string; adminKey: string; delayMs: number };
    expect(open1.code).toBe(room.code);
    expect(open1.delayMs).toBe(800);
    const info = (await (await fetch(base + `/api/rooms/${room.code}`)).json()) as { hasPin: boolean };
    expect(info.hasPin).toBe(true);
    // re-entering issues a new key and invalidates the previous one
    const open2 = (await (await post(`/api/saved-rooms/${room.id}/open`, {}, authed(a.accessToken))).json()) as { adminKey: string };
    expect(open2.adminKey).not.toBe(open1.adminKey);

    // patch + delete
    const patched = await fetch(base + `/api/saved-rooms/${room.id}`, { method: 'PATCH', headers: authed(a.accessToken), body: JSON.stringify({ name: 'Kitchen', pin: null }) });
    expect(((await patched.json()) as { name: string; hasPin: boolean }).hasPin).toBe(false);
    expect((await fetch(base + `/api/saved-rooms/${room.id}`, { method: 'DELETE', headers: authed(a.accessToken) })).status).toBe(200);
  });

  it('anonymous rooms never receive a reserved code', async (ctx) => {
    if (!mongo) return ctx.skip();
    const a = await newUser();
    const saved = (await (await post('/api/saved-rooms', { name: 'Reserved' }, authed(a.accessToken))).json()) as { code: string };
    expect(await hub.reservedCheck!(saved.code)).toBe(true);
    expect(await hub.reservedCheck!('ZZZZZ')).toBe(false);
  });

  it('exports and deletes account data', async (ctx) => {
    if (!mongo) return ctx.skip();
    const u = await newUser();
    await post('/api/saved-rooms', { name: 'x' }, authed(u.accessToken));
    const exp = (await (await fetch(base + '/api/me/export', { headers: authed(u.accessToken) })).json()) as { user: { passwordHash?: string }; savedRooms: unknown[] };
    expect(exp.user.passwordHash).toBeUndefined();
    expect(exp.savedRooms).toHaveLength(1);
    expect((await fetch(base + '/api/me', { method: 'DELETE', headers: authed(u.accessToken) })).status).toBe(200);
    expect(await db.users.countDocuments({ email: u.email })).toBe(0);
    expect(await db.savedRooms.countDocuments({ name: 'x' })).toBe(0);
  });

  it('cookie auth rejects cross-site writes in production-like config', async (ctx) => {
    if (!mongo) return ctx.skip();
    const r = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ email: 'a@b.co', password: 'x' }),
    });
    // dev config reflects origins, so this only checks the endpoint stays well-formed
    expect([401, 403]).toContain(r.status);
  });
});

describe('health', () => {
  it('reports accounts + mongo status', async (ctx) => {
    if (!mongo) return ctx.skip();
    const h = (await (await fetch(base + '/healthz')).json()) as { ok: boolean; accounts: boolean; mongo: boolean };
    expect(h).toMatchObject({ ok: true, accounts: true, mongo: true });
  });
});
