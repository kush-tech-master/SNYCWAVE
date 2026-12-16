import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { AppRouterCacheProvider } from '@mui/material-nextjs/v16-appRouter';
import { Providers } from '@/components/Providers';

// the relay URL is read at request time so one build runs in every environment
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: { default: 'SyncWave – turn every phone into a synced speaker', template: '%s · SyncWave' },
  description:
    'Share your laptop’s audio with every phone in the room, perfectly in sync. No sign-up, no app: join with a code, QR or link.',
  applicationName: 'SyncWave',
  appleWebApp: { capable: true, title: 'SyncWave', statusBarStyle: 'black-translucent' },
  icons: { icon: '/icon.svg', apple: '/icons/icon-192.png' },
};

export const viewport: Viewport = {
  themeColor: '#0a0c14',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  const serverUrl = process.env.SYNCWAVE_SERVER_URL ?? process.env.NEXT_PUBLIC_SERVER_URL ?? '';
  return (
    <html lang="en">
      <body>
        <AppRouterCacheProvider>
          <Providers serverUrl={serverUrl}>{children}</Providers>
        </AppRouterCacheProvider>
      </body>
    </html>
  );
}
