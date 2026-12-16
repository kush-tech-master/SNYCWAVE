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
