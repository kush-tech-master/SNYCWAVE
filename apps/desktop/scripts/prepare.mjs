// Bundles the relay into ONE self-contained file and stages the Next.js standalone build next to it,
// so the desktop app needs neither node_modules nor a separate Node install.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const out = path.resolve(root, 'apps/desktop/build');
const webBuild = path.join(root, 'apps/web/.next/standalone');

if (!existsSync(webBuild)) {
  console.error('Web build missing. Run `npm run build -w @syncwave/web` first.');
  process.exit(1);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

await build({
  entryPoints: [path.join(root, 'apps/server/src/index.ts')],
  outfile: path.join(out, 'server.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  logLevel: 'warning',
  // optional native add-ons of ws / mongodb: absent is fine, they are feature-detected
  external: ['bufferutil', 'utf-8-validate', 'kerberos', 'snappy', '@mongodb-js/zstd', '@aws-sdk/credential-providers', 'gcp-metadata', 'mongodb-client-encryption', 'socks', '@sentry/node'],
});

cpSync(webBuild, path.join(out, 'web'), { recursive: true });
cpSync(path.join(root, 'apps/web/.next/static'), path.join(out, 'web/apps/web/.next/static'), { recursive: true });
cpSync(path.join(root, 'apps/web/public'), path.join(out, 'web/apps/web/public'), { recursive: true });
console.log('desktop build staged in', out);
