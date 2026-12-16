import { randomUUID } from 'node:crypto';
import { MAX_DEVICES } from '@syncwave/shared';

export interface Config {
  port: number;
  host: string;
  store: 'redis' | 'memory';
  redisUrl: string;
  /** null = reflect any origin (dev). [] = none. */
  corsOrigins: string[] | null;
  trustProxy: boolean;
  instanceId: string;
  /** Public WS/HTTP base URL of this instance, used to redirect clients to the room's owner. */
  instanceUrl: string;
  maxDevices: number;
  /** Multiplies all per-IP rate limits (tests / load tests use a large value). */
  rateScale: number;
  /** Expose this machine's LAN IPs (local mode only). */
  lanDiscovery: boolean;
  /** Accounts + saved rooms are enabled only when MONGODB_URI is set. */
  mongoUri: string;
  mongoDb: string;
  jwtSecret: string;
  cookieDomain: string;
  metricsToken?: string;
  sentryDsn?: string;
  logLevel: string;
  production: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === 'production';
  const origins = env.CORS_ORIGINS?.split(',').map((s) => s.trim()).filter(Boolean);
  return {
    port: Number(env.PORT) || 4000,
    host: env.HOST || '0.0.0.0',
    store: env.STORE === 'memory' ? 'memory' : 'redis',
    redisUrl: env.REDIS_URL || 'redis://127.0.0.1:6379',
    corsOrigins: origins?.length ? origins : production ? [] : null,
    trustProxy: env.TRUST_PROXY === '1' || env.TRUST_PROXY === 'true',
    instanceId: env.INSTANCE_ID || randomUUID().slice(0, 8),
    instanceUrl: env.INSTANCE_URL || '',
    maxDevices: Number(env.MAX_DEVICES) || MAX_DEVICES,
    rateScale: Number(env.RATE_LIMIT_SCALE) || 1,
    lanDiscovery: env.LAN_DISCOVERY === '1',
    mongoUri: env.MONGODB_URI || '',
    mongoDb: env.MONGODB_DB || 'syncwave',
    jwtSecret: env.JWT_SECRET || '',
    cookieDomain: env.COOKIE_DOMAIN || '',
    metricsToken: env.METRICS_TOKEN || undefined,
    sentryDsn: env.SENTRY_DSN || undefined,
    logLevel: env.LOG_LEVEL || 'info',
    production,
  };
}

/** Throws on settings that would make production unsafe. */
export function validateConfig(cfg: Config): void {
  if (!cfg.mongoUri) return; // accounts disabled: anonymous rooms only
  if (!cfg.jwtSecret || cfg.jwtSecret.length < 32) {
    throw new Error('JWT_SECRET (at least 32 characters) is required when MONGODB_URI is set');
  }
}
