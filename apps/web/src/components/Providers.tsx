'use client';
import { useEffect, type ReactNode } from 'react';
import CssBaseline from '@mui/material/CssBaseline';
import GlobalStyles from '@mui/material/GlobalStyles';
import { ThemeProvider } from '@mui/material/styles';
import { AuthProvider } from '@/lib/auth';
import { ConfigProvider } from '@/lib/config';
import { theme } from '@/lib/theme';

export function Providers({ serverUrl, children }: { serverUrl: string; children: ReactNode }) {
  useEffect(() => {
    if ('serviceWorker' in navigator && window.isSecureContext && process.env.NODE_ENV === 'production') {
      navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    }
    const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
    if (dsn) void import('@sentry/browser').then((S) => S.init({ dsn, tracesSampleRate: 0 }));
  }, []);

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <GlobalStyles
        styles={{
          html: { colorScheme: 'dark' },
          body: {
            background:
              'radial-gradient(1200px 600px at 10% -10%, rgba(139,123,255,0.16), transparent 60%), radial-gradient(900px 500px at 100% 0%, rgba(45,212,191,0.10), transparent 55%), #0a0c14',
            minHeight: '100dvh',
            paddingBottom: 'env(safe-area-inset-bottom)',
          },
          '@keyframes swBar': { '0%,100%': { transform: 'scaleY(0.25)' }, '50%': { transform: 'scaleY(1)' } },
          '@keyframes swPulse': { '0%': { boxShadow: '0 0 0 0 rgba(139,123,255,0.5)' }, '100%': { boxShadow: '0 0 0 28px rgba(139,123,255,0)' } },
        }}
      />
      <ConfigProvider serverUrl={serverUrl}>
        <AuthProvider>{children}</AuthProvider>
      </ConfigProvider>
    </ThemeProvider>
  );
}
