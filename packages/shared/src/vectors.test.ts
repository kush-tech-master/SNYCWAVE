import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CaptureClock } from './capture-clock';
import { ClockEstimator } from './clock';
import { isValidCode, normalizeCode } from './room';
import { decodeAudioPacket, encodeAudioPacket, PACKET_TYPE_OPUS } from './packet';

/**
 * Golden vectors for the wire protocol. Native ports (apps/ios/SyncWaveKit, apps/android) load the same
 * JSON and must reproduce it, so the three implementations cannot drift apart silently.
 * Regenerate deliberately with:  UPDATE_VECTORS=1 npx vitest run packages/shared
 */
const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../test-vectors/protocol.json');

const hex = (u: Uint8Array) => Buffer.from(u).toString('hex');
const unhex = (h: string) => new Uint8Array(Buffer.from(h, 'hex'));

function lcg(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

function build() {
  const packets = [
    { type: PACKET_TYPE_OPUS, streamId: 1, sequence: 0, captureTime: 1234.5, sampleRate: 48000, channels: 2, payload: 'f8ffff' },
    { type: PACKET_TYPE_OPUS, streamId: 0xdeadbeef, sequence: 0xffffffff, captureTime: 1.7e12 + 0.25, sampleRate: 48000, channels: 2, payload: '00'.repeat(160) },
    { type: PACKET_TYPE_OPUS, streamId: 42, sequence: 7, captureTime: -5.5, sampleRate: 16000, channels: 1, payload: 'abcdef0123' },
  ].map((p) => {
    const encoded = encodeAudioPacket(p, unhex(p.payload));
    return { header: { ...p, payload: undefined }, payloadHex: p.payload, encodedHex: hex(encoded) };
  });

  const good = hex(encodeAudioPacket({ type: 1, streamId: 1, sequence: 1, captureTime: 10, sampleRate: 48000, channels: 2 }, unhex('aa')));
  const patch = (offset: number, bytes: string) => good.slice(0, offset * 2) + bytes + good.slice(offset * 2 + bytes.length);
  const invalid = [
    { name: 'empty', hex: '' },
    { name: 'header only (no payload)', hex: good.slice(0, 44) },
    { name: 'unknown type', hex: patch(0, '02') },
    { name: 'zero channels', hex: patch(21, '00') },
    { name: 'three channels', hex: patch(21, '03') },
    { name: 'sample rate too low', hex: patch(17, '00001f3f') },
    { name: 'NaN capture time', hex: patch(9, '7ff8000000000000') },
    { name: 'payload too large', hex: good.slice(0, 44) + '00'.repeat(2001) },
  ];
  for (const i of invalid) expect(decodeAudioPacket(unhex(i.hex)), i.name).toBeNull();

  // ---- clock estimator: samples are [sent, serverTime, received]
  const rnd = lcg(7);
  const clockCases = [0, 1].map((variant) => {
    const trueOffset = variant === 0 ? 12_345.678 : -250.25;
    const samples: [number, number, number][] = [];
    let t = 1_000_000;
    for (let i = 0; i < 40; i++) {
      const up = 3 + rnd() * (i % 5 === 0 ? 40 : 6); // some samples are queued badly
      const down = 3 + rnd() * (i % 7 === 0 ? 60 : 6);
      const server = t + up + trueOffset;
      samples.push([t, server, t + up + down]);
      t += 120;
    }
    const est = new ClockEstimator();
    const checkpoints: { after: number; offset: number; rtt: number; ready: boolean }[] = [];
    samples.forEach(([s, sv, r], i) => {
      est.addSample(s, sv, r);
      if ([0, 2, 9, 29, 39].includes(i)) checkpoints.push({ after: i + 1, offset: est.offset, rtt: est.rtt, ready: est.ready });
    });
    return { samples, checkpoints };
  });

  // ---- capture clock: arrival times of 20 ms frames with jitter and a 30 ms step at frame 25 (a window boundary)
  const r2 = lcg(99);
  const arrivals: number[] = [];
  for (let i = 0; i < 300; i++) arrivals.push(5_000_000 + i * 20 + r2() * 4 + (i >= 25 ? 30 : 0));
  const cc = new CaptureClock();
  const timestamps = arrivals.map((a) => cc.next(a));

  const codes = ['abcde', 'AB-CD E', 'ab0de', '23456', 'ZZZZZ', 'abcd', 'abcdef', 'I1O0L'].map((c) => ({
    input: c,
    normalized: normalizeCode(c),
    valid: isValidCode(normalizeCode(c)),
  }));

  return {
    description: 'Golden vectors for the SyncWave wire protocol. See packages/shared/src/vectors.test.ts',
    packets,
    invalidPackets: invalid,
    clock: clockCases,
    captureClock: { frameMs: 20, arrivals, timestamps, realignments: cc.realignments },
    roomCodes: codes,
  };
}

describe('protocol vectors', () => {
  it('match the committed golden file (native ports verify the same file)', () => {
    const built = build();
    if (process.env.UPDATE_VECTORS === '1' || !existsSync(FILE)) {
      writeFileSync(FILE, JSON.stringify(built, null, 1) + '\n');
    }
    const committed = JSON.parse(readFileSync(FILE, 'utf8'));
    expect(JSON.parse(JSON.stringify(built))).toEqual(committed);
  });

  it('round-trips every vector packet', () => {
    const v = JSON.parse(readFileSync(FILE, 'utf8')) as ReturnType<typeof build>;
    for (const p of v.packets) {
      const dec = decodeAudioPacket(unhex(p.encodedHex))!;
      expect(dec.header.captureTime).toBe(p.header.captureTime);
      expect(hex(dec.payload)).toBe(p.payloadHex);
    }
  });

  it('exercises the capture-clock realignment', () => {
    const v = JSON.parse(readFileSync(FILE, 'utf8')) as ReturnType<typeof build>;
    expect(v.captureClock.realignments).toBeGreaterThanOrEqual(1);
  });
});
