// End-to-end check of the native listener: a real relay, the Swift host streaming Opus, and the Swift listener
// (RoomListener → Opus decode → SyncRenderer, played into memory) reporting what it heard.
//   npm run build -w @syncwave/server && (cd apps/ios/SyncWaveKit && swift build) && node apps/ios/scripts/verify-swift-listener.mjs
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const pkg = path.join(root, 'apps/ios/SyncWaveKit');
const PORT = 4101;
const BASE = `http://127.0.0.1:${PORT}`;
const children = [];
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`);
  if (!ok) failures.push(what);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stopAll = () => children.forEach((c) => c.exitCode === null && c.kill('SIGTERM'));
process.on('exit', stopAll);

const server = spawn('node', [path.join(root, 'apps/server/dist/index.js')], {
  env: { ...process.env, PORT: String(PORT), STORE: 'memory', LOG_LEVEL: 'silent', NODE_ENV: 'development', MONGODB_URI: '' },
  stdio: 'ignore',
});
children.push(server);
for (let i = 0; i < 60; i++) {
  try {
    if ((await fetch(`${BASE}/healthz`)).ok) break;
  } catch {
    /* not up yet */
  }
  await sleep(250);
}

const lines = (child, onLine) => {
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      onLine(buf.slice(0, i));
      buf = buf.slice(i + 1);
    }
  });
};

const host = spawn('swift', ['run', '--skip-build', '--package-path', pkg, 'relay-smoke', BASE, '5'], { stdio: ['ignore', 'pipe', 'inherit'] });
children.push(host);
const room = await new Promise((resolve, reject) => {
  lines(host, (l) => l.startsWith('{') && resolve(JSON.parse(l)));
  host.on('exit', (c) => reject(new Error(`host exited early (${c})`)));
  setTimeout(() => reject(new Error('host did not announce a room')), 60000);
});
check(/^[A-Z0-9]{5}$/.test(room.code), `Swift host created room ${room.code}`);

const listener = spawn('swift', ['run', '--skip-build', '--package-path', pkg, 'listener-smoke', BASE, room.code, '11'], { stdio: ['ignore', 'pipe', 'inherit'] });
children.push(listener);
let result = null;
lines(listener, (l) => {
  if (l.startsWith('{') && l.includes('"ok"')) result = JSON.parse(l);
});
await new Promise((r) => listener.on('exit', r));
stopAll();

check(!!result && result.ok === true, `listener joined and played${result && !result.ok ? ': ' + result.error : ''}`);
if (result?.ok) {
  console.log(result);
  const hz = (r) => result.frequencies.filter((f) => Math.abs(f.hz - r) <= 20).reduce((a, f) => a + f.windows, 0);
  check(result.loudWindows >= 20, `${result.loudWindows} loud 100 ms windows were played (≥ 20 for a 5 s stream)`);
  const high = result.frequencies.filter((f) => f.hz >= 930 && f.hz <= 1010).reduce((a, f) => a + f.windows, 0);
  check(high >= 2, `the 1 kHz beeps were heard (${high} windows at 930–1010 Hz; beeps straddle window edges)`);
  check(hz(880) + hz(890) >= 15, `880 Hz tone heard (${hz(880)} windows)`);
  check(Math.abs(result.meanRms - 0.354) < 0.06, `level rms ${result.meanRms.toFixed(3)} ≈ 0.354`);
  check(result.jumps <= 1, `${result.jumps} timeline jump(s)`);
  check(result.lateDropped <= 2, `${result.lateDropped} late chunk(s) dropped`);
}
console.log(failures.length ? `\n${failures.length} FAILED` : '\nALL PASSED');
process.exit(failures.length ? 1 : 0);
