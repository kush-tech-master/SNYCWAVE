// Load test: 1 admin streaming 50 pkt/s + N listeners. Reports delivery rate and fan-out jitter.
//   node scripts/loadtest.mjs [listeners=500] [seconds=15] [http=http://127.0.0.1:4000]
import WebSocket from 'ws';

const N = Number(process.argv[2] || 500);
const SECONDS = Number(process.argv[3] || 15);
const HTTP = process.argv[4] || 'http://127.0.0.1:4000';
const WS = HTTP.replace(/^http/, 'ws') + '/ws';

const room = await (await fetch(`${HTTP}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
if (!room.code) throw new Error('could not create room (is MAX_DEVICES / RATE_LIMIT_SCALE raised for the test?)');
console.log(`room ${room.code}; ${N} listeners; ${SECONDS}s`);

const header = (seq, t) => {
  const b = Buffer.alloc(22 + 120);
  b.writeUInt8(1, 0); b.writeUInt32BE(42, 1); b.writeUInt32BE(seq, 5); b.writeDoubleBE(t, 9);
  b.writeUInt32BE(48000, 17); b.writeUInt8(2, 21);
  return b;
};

const admin = new WebSocket(WS);
await new Promise((r) => admin.on('open', r));
admin.send(JSON.stringify({ t: 'join', code: room.code, deviceId: 'loadtest-admin-1', name: 'admin', role: 'admin', adminKey: room.adminKey }));
await new Promise((r) => admin.once('message', r));
admin.send(JSON.stringify({ t: 'stream', active: true, streamId: 42, sampleRate: 48000, channels: 2 }));

const stats = { joined: 0, packets: 0, errors: 0, gaps: [] };
const last = new Map();
const listeners = [];
const batch = 50;
for (let i = 0; i < N; i += batch) {
  await Promise.all(
    Array.from({ length: Math.min(batch, N - i) }, (_, k) => new Promise((resolve) => {
      const id = `loadtest-l-${String(i + k).padStart(6, '0')}`;
      const ws = new WebSocket(WS);
      listeners.push(ws);
      ws.on('open', () => ws.send(JSON.stringify({ t: 'join', code: room.code, deviceId: id, name: id.slice(-6), role: 'listener' })));
      ws.on('message', (d, bin) => {
        if (bin) {
          stats.packets++;
          const now = performance.now();
          const p = last.get(id);
          if (p) stats.gaps.push(now - p);
          last.set(id, now);
        } else if (JSON.parse(d.toString()).t === 'joined') { stats.joined++; resolve(); }
      });
      ws.on('error', () => { stats.errors++; resolve(); });
      setTimeout(resolve, 8000);
    })),
  );
}
console.log(`joined ${stats.joined}/${N} (errors ${stats.errors})`);

let seq = 0;
const t0 = performance.now();
const timer = setInterval(() => {
  const now = performance.timeOrigin + performance.now();
  admin.send(header(seq++, now));
}, 20);
await new Promise((r) => setTimeout(r, SECONDS * 1000));
clearInterval(timer);
await new Promise((r) => setTimeout(r, 500));

const secs = (performance.now() - t0) / 1000;
const expected = seq * stats.joined;
stats.gaps.sort((a, b) => a - b);
const q = (p) => stats.gaps[Math.floor(stats.gaps.length * p)]?.toFixed(1);
console.log(`sent ${seq} packets (${(seq / secs).toFixed(1)}/s) to ${stats.joined} listeners`);
console.log(`delivered ${stats.packets}/${expected} = ${((stats.packets / expected) * 100).toFixed(2)}%`);
console.log(`inter-packet gap per listener (ideal 20ms): p50=${q(0.5)} p95=${q(0.95)} p99=${q(0.99)} max=${stats.gaps.at(-1)?.toFixed(1)} ms`);
listeners.forEach((w) => w.close());
admin.close();
setTimeout(() => process.exit(0), 300);
