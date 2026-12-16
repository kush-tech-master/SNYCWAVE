'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useServerUrls } from './config';

export interface User {
  id: string;
  email: string;
  displayName: string;
  plan: 'free' | 'pro';
}

interface AuthState {
  /** null until the server answered; false = server runs without accounts. */
  enabled: boolean | null;
  user: User | null;
  loading: boolean;
  login(email: string, password: string): Promise<void>;
  register(email: string, password: string, displayName: string): Promise<void>;
  logout(): Promise<void>;
  /** fetch against the relay with the session cookie; refreshes the session once on 401. */
  api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T>;
  clear(): void;
}

const Ctx = createContext<AuthState | null>(null);

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const urls = useServerUrls();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  const raw = useCallback(
    async (path: string, init?: { method?: string; body?: unknown }) => {
      const hasBody = init?.body !== undefined;
      return fetch(`${urls.http}${path}`, {
        method: init?.method ?? (hasBody ? 'POST' : 'GET'),
        credentials: 'include',
        headers: hasBody ? { 'content-type': 'application/json' } : undefined,
        body: hasBody ? JSON.stringify(init!.body) : undefined,
      });
    },
    [urls.http],
  );

  const api = useCallback(
    async <T,>(path: string, init?: { method?: string; body?: unknown }): Promise<T> => {
      let res = await raw(path, init);
      if (res.status === 401 && !path.startsWith('/api/auth/')) {
        const r = await raw('/api/auth/refresh', { method: 'POST', body: {} });
        if (r.ok) res = await raw(path, init);
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new ApiError(res.status, data.error ?? 'Something went wrong');
      return data as T;
    },
    [raw],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const f = (await (await fetch(`${urls.http}/api/features`)).json()) as { accounts?: boolean };
        if (cancelled) return;
        setEnabled(!!f.accounts);
        if (f.accounts) {
          try {
            const me = await api<{ user: User }>('/api/me');
            if (!cancelled) setUser(me.user);
          } catch {
            /* not signed in */
          }
        }
      } catch {
        if (!cancelled) setEnabled(false);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [urls.http, api]);

  const value = useMemo<AuthState>(
    () => ({
      enabled,
      user,
      loading,
      api,
      clear: () => setUser(null),
      async login(email, password) {
        const r = await api<{ user: User }>('/api/auth/login', { body: { email, password } });
        setUser(r.user);
      },
      async register(email, password, displayName) {
        const r = await api<{ user: User }>('/api/auth/register', { body: { email, password, displayName } });
        setUser(r.user);
      },
      async logout() {
        await api('/api/auth/logout', { body: {} }).catch(() => undefined);
        setUser(null);
      },
    }),
    [enabled, user, loading, api],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}
