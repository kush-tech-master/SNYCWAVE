import { networkInterfaces } from 'node:os';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import { createRoomSchema, type RoomInfoResponse } from '@syncwave/shared';
import type { Config } from './config';
import { Hub } from './hub';
import { createMetrics } from './metrics';
import type { RoomStore } from './store';
import type { Database } from './db/mongo';
import cookie from '@fastify/cookie';
import { AuthService } from './auth/service';
import { TokenSigner } from './auth/tokens';
import { registerAccountRoutes } from './auth/routes';

export async function buildApp(cfg: Config, store: RoomStore, db: Database | null = null): Promise<{ app: FastifyInstance; hub: Hub }> {
  const app = Fastify({
    logger: cfg.logLevel === 'silent' ? false : { level: cfg.logLevel },
    trustProxy: cfg.trustProxy,
    bodyLimit: 4 * 1024,
  });
  const metrics = createMetrics();
  const hub = new Hub(store, cfg, app.log, metrics);

  await app.register(cors, {
    origin: cfg.corsOrigins === null ? true : cfg.corsOrigins,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
  });
  await app.register(cookie);
  // Clients (fetch, native HTTP stacks) often send a JSON content-type with an empty body on DELETE/POST.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const text = typeof body === 'string' ? body : body.toString();
    if (text.trim() === '') return done(null, undefined);
    try {
      done(null, JSON.parse(text));
    } catch {
      const err = new Error('Invalid JSON') as Error & { statusCode: number };
      err.statusCode = 400;
      done(err, undefined);
    }
  });
  await app.register(websocket, {
    options: { maxPayload: 16 * 1024, perMessageDeflate: false },
  });

  app.get('/healthz', async (_req, reply) => {
    const mongo = db ? await db.ping() : null;
    const ok = mongo !== false;
    if (!ok) void reply.code(503);
    return { ok, instance: cfg.instanceId, accounts: !!db, mongo };
  });

  app.get('/api/features', async () => ({ accounts: !!db }));

  if (db) {
    hub.reservedCheck = async (code) => (await db.savedRooms.countDocuments({ code }, { limit: 1 })) > 0;
    await registerAccountRoutes(app, { cfg, db, auth: new AuthService(db, new TokenSigner(cfg.jwtSecret)), hub, store });
  }

  app.get('/metrics', async (req, reply) => {
    if (cfg.metricsToken && req.headers.authorization !== `Bearer ${cfg.metricsToken}`) {
      return reply.code(401).send('unauthorized');
    }
    hub.updateGauges();
    reply.header('content-type', metrics.registry.contentType);
    return metrics.registry.metrics();
  });

  // Local mode only: lets the host page offer a LAN address so phones can reach the laptop.
  app.get('/api/lan', async (_req, reply) => {
    if (!cfg.lanDiscovery) return reply.code(404).send({ error: 'not enabled' });
    const ips = Object.values(networkInterfaces())
      .flat()
      .filter((i): i is NonNullable<typeof i> => !!i && i.family === 'IPv4' && !i.internal)
      .map((i) => i.address);
    return { ips };
  });

  app.post('/api/rooms', async (req, reply) => {
    const hits = await store.hit(`create:${req.ip}`, 600);
    if (hits > 10 * cfg.rateScale) return reply.code(429).send({ error: 'Too many rooms created. Try again later.' });
    const parsed = createRoomSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid request' });
    return hub.createRoom(parsed.data);
  });

  app.get<{ Params: { code: string } }>('/api/rooms/:code', async (req, reply): Promise<RoomInfoResponse | undefined> => {
    if ((await store.hit(`lookup:${req.ip}`, 60)) > 60 * cfg.rateScale) {
      void reply.code(429).send({ error: 'Slow down.' });
      return;
    }
    const info = await hub.roomInfo(req.params.code);
    if (!info) {
      // guessing codes is the attack: count misses harder
      if ((await store.hit(`lookupmiss:${req.ip}`, 600)) > 15 * cfg.rateScale) {
        void reply.code(429).send({ error: 'Too many unknown codes. Try again later.' });
        return;
      }
      void reply.code(404).send({ error: 'Room not found' });
      return;
    }
    return info;
  });

  app.get('/ws', { websocket: true }, (socket, req) => {
    const origin = req.headers.origin;
    if (cfg.corsOrigins && origin && !cfg.corsOrigins.includes(origin)) {
      socket.close(1008, 'origin not allowed');
      return;
    }
    const conn = hub.newConn(socket, req.ip);
    const joinTimer = setTimeout(() => {
      if (!conn.room) socket.close(4000, 'join timeout');
    }, 8000);
    joinTimer.unref();
    // ws-level keepalive (browsers answer protocol pings automatically)
    const keepalive = setInterval(() => {
      if (socket.readyState === 1) socket.ping();
    }, 15_000);
    keepalive.unref();

    socket.on('message', (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
      if (isBinary) {
        const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
        hub.onBinary(conn, buf);
      } else {
        const text = Array.isArray(data) ? Buffer.concat(data).toString() : data.toString();
        void hub.onText(conn, text);
      }
    });
    socket.on('close', () => {
      clearTimeout(joinTimer);
      clearInterval(keepalive);
      hub.onClose(conn);
    });
    socket.on('error', (err: Error) => app.log.debug({ err }, 'socket error'));
  });

  return { app, hub };
}
