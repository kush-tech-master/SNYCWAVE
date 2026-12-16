// "Local mode": run the relay + web UI on this laptop so phones on the same Wi-Fi can join
// with no cloud, no cloud bandwidth cost and the lowest possible latency.
//   npm run build && npm run local
import { spawn } from 'node:child_process';
import { networkInterfaces } from 'node:os';

const WEB_PORT = process.env.WEB_PORT || '3000';
const SERVER_PORT = process.env.PORT || '4000';
const lan = Object.values(networkInterfaces())
  .flat()
  .filter((i) => i && i.family === 'IPv4' && !i.internal)
  .map((i) => i.address);

const env = {
  ...process.env,
  PORT: SERVER_PORT,
  STORE: process.env.STORE || (process.env.REDIS_URL ? 'redis' : 'memory'),
  LAN_DISCOVERY: '1',
  SYNCWAVE_SERVER_URL: '',
};

console.log('\n  SyncWave local mode');
console.log(`  Host (this laptop):  http://localhost:${WEB_PORT}`);
for (const ip of lan) console.log(`  Phones on this Wi-Fi: http://${ip}:${WEB_PORT}`);
console.log(`  State store: ${env.STORE}\n`);

const run = (name, cmd, args, extra = {}, cwd = process.cwd()) => {
  const p = spawn(cmd, args, { stdio: 'inherit', env: { ...env, ...extra }, shell: false, cwd });
  p.on('exit', (c) => {
    console.log(`[${name}] exited (${c})`);
    process.exit(c ?? 0);
  });
  return p;
};
// NODE_ENV=development on the relay = reflect any origin, so phones on LAN IPs can connect
run('server', 'node', ['apps/server/dist/index.js'], { NODE_ENV: 'development' });
run('web', 'npx', ['next', 'start', '-H', '0.0.0.0', '-p', WEB_PORT], { NODE_ENV: 'production' }, new URL('../apps/web', import.meta.url).pathname);
