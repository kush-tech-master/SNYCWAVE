// End-to-end check of the Swift host against a real relay: the relay runs here, the Swift host streams Opus,
// and an independent Node listener decodes it with the same WASM decoder the web app uses as a fallback.
//   npm run build -w @syncwave/server && node apps/ios/scripts/verify-swift-host.mjs
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import WebSocket from 'ws';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(path.join(root, 'apps/web/package.json'));
const { OpusDecoder } = require('opus-decoder');
const PORT = 4100;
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

// ---- 1) relay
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

// ---- 2) Swift host
const host = spawn('swift', ['run', '--skip-build', '--package-path', path.join(root, 'apps/ios/SyncWaveKit'), 'relay-smoke', BASE, '4'], {
  stdio: ['ignore', 'pipe', 'inherit'],
});
children.push(host);
const first = await new Promise((resolve, reject) => {
  let buf = '';
  host.stdout.on('data', (d) => {
    buf += d;
    const line = buf.split('\n').find((l) => l.startsWith('{'));
    if (line) resolve(JSON.parse(line));
  });
  host.on('exit', (c) => reject(new Error(`swift host exited early (${c}): ${buf}`)));
  setTimeout(() => reject(new Error('swift host did not announce a room')), 60000);
});
check(/^[A-Z0-9]{5}$/.test(first.code), `Swift host created room ${first.code} and joined as admin`);

// ---- 3) independent listener
const packets = [];
let listenerError = null;
let sawStream = false;
const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
ws.on('message', (data, isBinary) => {
  if (isBinary) packets.push({ at: Date.now(), buf: Buffer.from(data) });
  else {
    const m = JSON.parse(data.toString());
    if (m.t === 'error') listenerError = m.message;
    if (m.t === 'room' && m.room.stream.active) sawStream = true;
  }
});
await new Promise((r) => ws.on('open', r));
ws.send(JSON.stringify({ t: 'join', code: first.code, deviceId: 'verifier-device-01', name: 'Verifier', role: 'listener' }));
await new Promise((resolve) => host.on('exit', resolve));
await sleep(300);
ws.close();
stopAll();

check(!listenerError, `listener joined without error${listenerError ? ': ' + listenerError : ''}`);
check(sawStream, 'relay announced the stream to the listener');
check(packets.length >= 150, `received ${packets.length} packets (≥ 150 expected for 4 s)`);

// ---- 4) packet structure
const parsed = packets.map(({ at, buf }) => ({
  at,
  type: buf.readUInt8(0),
  streamId: buf.readUInt32BE(1),
  seq: buf.readUInt32BE(5),
  capture: buf.readDoubleBE(9),
  sr: buf.readUInt32BE(17),
  ch: buf.readUInt8(21),
  payload: new Uint8Array(buf.subarray(22)),
}));
check(parsed.every((p) => p.type === 1 && p.sr === 48000 && p.ch === 2), 'every packet has type=Opus, 48 kHz, 2 channels');
check(parsed.every((p) => p.streamId === first.streamId), 'every packet carries the announced streamId');
let gaps = 0;
for (let i = 1; i < parsed.length; i++) if (parsed[i].seq !== parsed[i - 1].seq + 1) gaps++;
check(gaps === 0, `sequence numbers are contiguous (${gaps} gaps)`);
const deltas = parsed.slice(1).map((p, i) => p.capture - parsed[i].capture);
const bad = deltas.filter((d) => Math.abs(d - 20) > 15).length;
check(bad <= 2, `capture timestamps advance ~20 ms per packet (${bad} outliers of ${deltas.length})`);
const lat = parsed.map((p) => p.at - p.capture);
const med = lat.sort((a, b) => a - b)[Math.floor(lat.length / 2)];
check(med > -50 && med < 400, `capture time is on the server clock (median send→receive ${med.toFixed(0)} ms)`);

// ---- 5) audio: decode with the web app's WASM Opus decoder and find the tones
const dec = new OpusDecoder({ channels: 2, sampleRate: 48000 });
await dec.ready;
const pcm = [];
let decodeErrors = 0;
for (const p of parsed) {
  try {
    const r = dec.decodeFrame(p.payload);
    if (r.samplesDecoded > 0) pcm.push(r.channelData[0]);
    else decodeErrors++;
  } catch {
    decodeErrors++;
  }
}
check(decodeErrors === 0, `all payloads decode as valid Opus (${decodeErrors} errors)`);
const samples = new Float32Array(pcm.reduce((n, a) => n + a.length, 0));
let o = 0;
for (const a of pcm) {
  samples.set(a, o);
  o += a.length;
}
const durMs = (samples.length / 48000) * 1000;
check(Math.abs(durMs - parsed.length * 20) < 1, `decoded ${durMs.toFixed(0)} ms of audio for ${parsed.length} packets`);

const goertzel = (x, f) => {
  const k = (2 * Math.PI * f) / 48000;
  let s1 = 0;
  let s2 = 0;
  for (const v of x) {
    const s = v + 2 * Math.cos(k) * s1 - s2;
    s2 = s1;
    s1 = s;
  }
  return Math.sqrt(s1 * s1 + s2 * s2 - 2 * Math.cos(k) * s1 * s2) / x.length;
};
// skip codec priming, then look at a 50 ms slice inside a 1 kHz beep (t=1.0–1.1 s) and inside the 880 Hz stretch (t=1.5 s)
const slice = (t0) => samples.subarray(Math.round(t0 * 48000), Math.round((t0 + 0.05) * 48000));
const beep = slice(1.03);
const body = slice(1.5);
check(goertzel(beep, 1000) > 5 * goertzel(beep, 880), 'the 1 kHz beep is clearly 1 kHz after the Opus round trip');
check(goertzel(body, 880) > 5 * goertzel(body, 1000), 'the body of the tone is clearly 880 Hz');
const rms = Math.sqrt(body.reduce((s, v) => s + v * v, 0) / body.length);
check(rms > 0.2 && rms < 0.5, `level is sensible (rms ${rms.toFixed(3)}, expected ≈0.35)`);

console.log(failures.length ? `\n${failures.length} FAILED` : '\nAll checks passed');
process.exit(failures.length ? 1 : 0);
