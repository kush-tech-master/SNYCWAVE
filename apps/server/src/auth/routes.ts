import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { DELAY_MAX_MS, DELAY_MIN_MS, generateRoomCode, normalizeCode } from '@syncwave/shared';
import type { Config } from '../config';
import type { Database } from '../db/mongo';
import type { SavedRoomDoc, UserDoc } from '../db/models';
import type { Hub } from '../hub';
import type { RoomStore } from '../store';
import { cryptoRandomInt, sha256 } from '../util';
import { AuthError, type AuthService, type IssuedSession } from './service';
import { ACCESS_TTL_S, REFRESH_TTL_S } from './tokens';

const AT_COOKIE = 'sw_at';
const RT_COOKIE = 'sw_rt';
const MAX_SAVED_ROOMS = 20;

const emailSchema = z.string().trim().toLowerCase().email().max(254);
const passwordSchema = z.string().min(8).max(200);
const registerSchema = z.object({ email: emailSchema, password: passwordSchema, displayName: z.string().trim().min(1).max(40) });
const loginSchema = z.object({ email: emailSchema, password: z.string().min(1).max(200) });
const pinSchema = z.string().regex(/^\d{4,8}$/);
const savedRoomCreate = z.object({
  name: z.string().trim().min(1).max(60),
  pin: pinSchema.optional(),
  delayMs: z.number().int().min(DELAY_MIN_MS).max(DELAY_MAX_MS).optional(),
  requireApproval: z.boolean().optional(),
});
const savedRoomPatch = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  pin: pinSchema.nullable().optional(),
  delayMs: z.number().int().min(DELAY_MIN_MS).max(DELAY_MAX_MS).optional(),
  requireApproval: z.boolean().optional(),
});

declare module 'fastify' {
  interface FastifyRequest {
    user?: UserDoc;
    sessionId?: string;
  }
}

const publicRoom = (r: SavedRoomDoc) => ({
  id: r._id,
  name: r.name,
  code: r.code,
  hasPin: r.hasPin,
  delayMs: r.delayMs,
  requireApproval: r.requireApproval,
  createdAt: r.createdAt,
  lastUsedAt: r.lastUsedAt,
});

export interface AuthDeps {
  cfg: Config;
  db: Database;
  auth: AuthService;
  hub: Hub;
  store: RoomStore;
}

export async function registerAccountRoutes(app: FastifyInstance, d: AuthDeps): Promise<void> {
  const { cfg, db, auth, hub, store } = d;
  const secure = cfg.production;
  const nativeClient = (req: FastifyRequest) => req.headers['x-client'] === 'native';

  const setCookies = (reply: FastifyReply, s: IssuedSession) => {
    const base = { httpOnly: true, secure, sameSite: 'lax' as const, domain: cfg.cookieDomain || undefined };
    void reply.setCookie(AT_COOKIE, s.accessToken, { ...base, path: '/', maxAge: ACCESS_TTL_S });
    void reply.setCookie(RT_COOKIE, s.refreshToken, { ...base, path: '/api/auth', maxAge: REFRESH_TTL_S });
  };
  const clearCookies = (reply: FastifyReply) => {
    const base = { domain: cfg.cookieDomain || undefined };
    void reply.clearCookie(AT_COOKIE, { ...base, path: '/' });
    void reply.clearCookie(RT_COOKIE, { ...base, path: '/api/auth' });
  };
  const sessionBody = (req: FastifyRequest, s: IssuedSession) =>
    nativeClient(req) ? { user: s.user, accessToken: s.accessToken, refreshToken: s.refreshToken } : { user: s.user };

  /** Cookie auth is CSRF-exposed: state-changing requests must come from an allowed origin. */
  const originOk = (req: FastifyRequest): boolean => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return true;
    if (req.headers.authorization || nativeClient(req)) return true;
    const origin = req.headers.origin;
    if (!origin) return !cfg.production;
    return cfg.corsOrigins === null || cfg.corsOrigins.includes(origin);
  };

  const audit = (userId: string | null, action: string, req: FastifyRequest, roomCode: string | null = null) =>
    void db.audit.insertOne({ _id: randomUUID(), userId, action, roomCode, ip: req.ip, at: new Date() }).catch((e) => req.log.warn(e, 'audit failed'));

  const requireUser = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!originOk(req)) return void reply.code(403).send({ error: 'Origin not allowed' });
    const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : undefined;
    const token = bearer ?? req.cookies[AT_COOKIE];
    const res = token ? await auth.authenticate(token) : null;
    if (!res) return void reply.code(401).send({ error: 'Not signed in' });
    req.user = res.user;
    req.sessionId = res.sessionId;
  };

  const limited = async (req: FastifyRequest, reply: FastifyReply, key: string, max: number, windowSec: number): Promise<boolean> => {
    if ((await store.hit(key, windowSec)) > max * cfg.rateScale) {
      void reply.code(429).send({ error: 'Too many attempts. Try again later.' });
      return true;
    }
    return false;
  };

  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof AuthError) return reply.code(e.status).send({ error: e.message });
    throw e;
  };

  // ---------------------------------------------------------------- auth

  app.post('/api/auth/register', async (req, reply) => {
    if (!originOk(req)) return reply.code(403).send({ error: 'Origin not allowed' });
    if (await limited(req, reply, `reg:${req.ip}`, 5, 3600)) return;
    const p = registerSchema.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'Enter a valid email, a name, and a password of at least 8 characters.' });
    try {
      const s = await auth.register(p.data.email, p.data.password, p.data.displayName, { ip: req.ip, userAgent: req.headers['user-agent'] ?? '' });
      setCookies(reply, s);
      audit(s.user.id, 'register', req);
      return sessionBody(req, s);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post('/api/auth/login', async (req, reply) => {
    if (!originOk(req)) return reply.code(403).send({ error: 'Origin not allowed' });
    if (await limited(req, reply, `login:${req.ip}`, 20, 600)) return;
    const p = loginSchema.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'Enter your email and password.' });
    if (await limited(req, reply, `loginacct:${p.data.email}`, 8, 900)) return;
    try {
      const s = await auth.login(p.data.email, p.data.password, { ip: req.ip, userAgent: req.headers['user-agent'] ?? '' });
      setCookies(reply, s);
      audit(s.user.id, 'login', req);
      return sessionBody(req, s);
    } catch (e) {
      if (e instanceof AuthError) audit(null, 'login_failed', req);
      return fail(reply, e);
    }
  });

  app.post('/api/auth/refresh', async (req, reply) => {
    if (!originOk(req)) return reply.code(403).send({ error: 'Origin not allowed' });
    if (await limited(req, reply, `refresh:${req.ip}`, 60, 600)) return;
    const bodyToken = (req.body as { refreshToken?: unknown } | null)?.refreshToken;
    const token = typeof bodyToken === 'string' ? bodyToken : req.cookies[RT_COOKIE];
    if (!token) return reply.code(401).send({ error: 'Not signed in' });
    try {
      const s = await auth.refresh(token);
      setCookies(reply, s);
      return sessionBody(req, s);
    } catch (e) {
      clearCookies(reply);
      return fail(reply, e);
    }
  });

  app.post('/api/auth/logout', async (req, reply) => {
    if (!originOk(req)) return reply.code(403).send({ error: 'Origin not allowed' });
    const rt = req.cookies[RT_COOKIE];
    const bodyToken = (req.body as { refreshToken?: unknown } | null)?.refreshToken;
    const token = typeof bodyToken === 'string' ? bodyToken : rt;
    if (token) await auth.logoutByRefresh(token);
    clearCookies(reply);
    return { ok: true };
  });

  app.get('/api/me', { preHandler: requireUser }, async (req) => {
    const u = req.user!;
    return { user: { id: u._id, email: u.email, displayName: u.displayName, plan: u.plan } };
  });

  app.get('/api/me/export', { preHandler: requireUser }, async (req) => auth.exportData(req.user!._id));

  app.delete('/api/me', { preHandler: requireUser }, async (req, reply) => {
    audit(req.user!._id, 'account_deleted', req);
    await auth.deleteAccount(req.user!._id);
    clearCookies(reply);
    return { ok: true };
  });

  // ---------------------------------------------------------------- saved rooms

  app.get('/api/saved-rooms', { preHandler: requireUser }, async (req) => {
    const rooms = await db.savedRooms.find({ ownerId: req.user!._id }).sort({ lastUsedAt: -1, createdAt: -1 }).toArray();
    return { rooms: rooms.map(publicRoom) };
  });

  app.post('/api/saved-rooms', { preHandler: requireUser }, async (req, reply) => {
    const p = savedRoomCreate.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'Invalid room settings' });
    const owner = req.user!._id;
    if ((await db.savedRooms.countDocuments({ ownerId: owner })) >= MAX_SAVED_ROOMS) {
      return reply.code(409).send({ error: `You can keep up to ${MAX_SAVED_ROOMS} saved rooms.` });
    }
    for (let attempt = 0; attempt < 12; attempt++) {
      const code = generateRoomCode(cryptoRandomInt);
      if (await store.getRoom(code)) continue; // currently live as an anonymous room
      const doc: SavedRoomDoc = {
        _id: randomUUID(),
        ownerId: owner,
        name: p.data.name,
        code,
        pinHash: p.data.pin ? sha256(`pin:${code}:${p.data.pin}`) : null,
        hasPin: !!p.data.pin,
        delayMs: p.data.delayMs ?? 600,
        requireApproval: !!p.data.requireApproval,
        createdAt: new Date(),
        lastUsedAt: null,
      };
      try {
        await db.savedRooms.insertOne(doc);
      } catch (e) {
        if ((e as { code?: number }).code === 11000) continue;
        throw e;
      }
      audit(owner, 'saved_room_created', req, code);
      return publicRoom(doc);
    }
    return reply.code(503).send({ error: 'Could not reserve a room code. Try again.' });
  });

  app.patch<{ Params: { id: string } }>('/api/saved-rooms/:id', { preHandler: requireUser }, async (req, reply) => {
    const p = savedRoomPatch.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: 'Invalid room settings' });
    const room = await db.savedRooms.findOne({ _id: req.params.id, ownerId: req.user!._id });
    if (!room) return reply.code(404).send({ error: 'Room not found' });
    const set: Partial<SavedRoomDoc> = {};
    if (p.data.name !== undefined) set.name = p.data.name;
    if (p.data.delayMs !== undefined) set.delayMs = p.data.delayMs;
    if (p.data.requireApproval !== undefined) set.requireApproval = p.data.requireApproval;
    if (p.data.pin !== undefined) {
      set.pinHash = p.data.pin ? sha256(`pin:${room.code}:${p.data.pin}`) : null;
      set.hasPin = !!p.data.pin;
    }
    const updated = await db.savedRooms.findOneAndUpdate({ _id: room._id }, { $set: set }, { returnDocument: 'after' });
    return publicRoom(updated ?? { ...room, ...set });
  });

  app.delete<{ Params: { id: string } }>('/api/saved-rooms/:id', { preHandler: requireUser }, async (req, reply) => {
    const room = await db.savedRooms.findOneAndDelete({ _id: req.params.id, ownerId: req.user!._id });
    if (!room) return reply.code(404).send({ error: 'Room not found' });
    audit(req.user!._id, 'saved_room_deleted', req, room.code);
    return { ok: true };
  });

  /** Starts (or re-enters) the live room for a saved code. Issues a fresh admin key to the owner. */
  app.post<{ Params: { id: string } }>('/api/saved-rooms/:id/open', { preHandler: requireUser }, async (req, reply) => {
    if (await limited(req, reply, `open:${req.user!._id}`, 30, 600)) return;
    const room = await db.savedRooms.findOne({ _id: req.params.id, ownerId: req.user!._id });
    if (!room) return reply.code(404).send({ error: 'Room not found' });
    const res = await hub.openOwnedRoom({
      code: normalizeCode(room.code),
      ownerId: room.ownerId,
      delayMs: room.delayMs,
      pinHash: room.pinHash,
      requireApproval: room.requireApproval,
    });
    await db.savedRooms.updateOne({ _id: room._id }, { $set: { lastUsedAt: new Date() } });
    audit(req.user!._id, 'saved_room_opened', req, room.code);
    return res;
  });
}
