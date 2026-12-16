'use client';
import { createContext, useContext, useMemo, type ReactNode } from 'react';

interface ServerUrls {
  http: string;
  ws: string;
}

const Ctx = createContext<string>('');

export function ConfigProvider({ serverUrl, children }: { serverUrl: string; children: ReactNode }) {
  return <Ctx.Provider value={serverUrl}>{children}</Ctx.Provider>;
}

export function resolveServerUrls(configured: string): ServerUrls {
  let http = configured.replace(/\/+$/, '');
  if (!http && typeof window !== 'undefined') {
    // default: the relay runs on :4000 of whatever host served the page (works on a LAN IP too)
    http = `${window.location.protocol}//${window.location.hostname}:4000`;
  }
  return { http, ws: http.replace(/^http/, 'ws') + '/ws' };
}

export function useServerUrls(): ServerUrls {
  const configured = useContext(Ctx);
  return useMemo(() => resolveServerUrls(configured), [configured]);
}

/**
 * Base for account/API calls. When the relay is on another domain (Vercel site + Render relay) the browser would refuse to send the
 * session cookie cross-site, so those calls go to this site's own /api/* (rewritten to the relay in next.config.ts) and the cookie is first-party.
 * In local mode (no configured relay URL) the page talks to the relay directly.
 */
export function useApiBase(): string {
  const configured = useContext(Ctx);
  const urls = useServerUrls();
  return configured ? '' : urls.http;
}
