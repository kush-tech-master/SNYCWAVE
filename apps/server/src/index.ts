import { loadConfig, validateConfig } from './config';
import { Database } from './db/mongo';
import { buildApp } from './app';
import { MemoryStore, RedisStore, type RoomStore } from './store';

async function main() {
  const cfg = loadConfig();
  validateConfig(cfg);

  if (cfg.sentryDsn) {
    const Sentry = await import('@sentry/node');
    Sentry.init({ dsn: cfg.sentryDsn, tracesSampleRate: 0 });
  }

  const store: RoomStore = cfg.store === 'memory' ? new MemoryStore() : RedisStore.connect(cfg.redisUrl);
  const db = cfg.mongoUri ? await Database.connect(cfg.mongoUri, cfg.mongoDb) : null;
  const { app, hub } = await buildApp(cfg, store, db);
  hub.start();

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    await hub.shutdown();
    await app.close();
    await store.close();
    await db?.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ port: cfg.port, host: cfg.host });
  app.log.info({ instance: cfg.instanceId, store: cfg.store, accounts: !!db }, 'SyncWave server ready');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
