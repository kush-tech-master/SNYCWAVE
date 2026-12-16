import os from 'node:os';
import path from 'node:path';
import type { NextConfig } from 'next';

// Let phones on the same Wi-Fi load the dev server (HMR / _next assets) by LAN IP.
const lanIps = Object.values(os.networkInterfaces())
  .flat()
  .filter((i): i is os.NetworkInterfaceInfo => !!i && i.family === 'IPv4' && !i.internal)
  .map((i) => i.address);

const relay = (process.env.SYNCWAVE_SERVER_URL ?? process.env.NEXT_PUBLIC_SERVER_URL ?? '').replace(/\/+$/, '');

const config: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: path.join(__dirname, '../../'),
  transpilePackages: ['@syncwave/shared'],
  allowedDevOrigins: lanIps,
  turbopack: {
    resolveAlias: { '@eshaz/web-worker': './src/lib/stubs/web-worker.js' },
  },
  poweredByHeader: false,
  // Account + saved-room API goes through this site so the session cookie is first-party (see useApiBase).
  async rewrites() {
    return relay ? [{ source: '/api/:path*', destination: `${relay}/api/:path*` }] : [];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          // display-capture + microphone are needed for hosting / calibration
          { key: 'Permissions-Policy', value: 'display-capture=(self), microphone=(self), camera=()' },
        ],
      },
      { source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'no-cache' }] },
    ];
  },
};

export default config;
