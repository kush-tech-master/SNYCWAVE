import { describe, expect, it } from 'vitest';
import {
  CaptureClock,
  ClockEstimator,
  DriftController,
  PACKET_HEADER_BYTES,
  PACKET_TYPE_OPUS,
  CODE_ALPHABET,
  clientMessageSchema,
  decodeAudioPacket,
  encodeAudioPacket,
  findChirp,
  generateRoomCode,
  isValidCode,
  makeChirp,
  normalizeCode,
  peekPacketHeader,
} from './index';

describe('room codes', () => {
  it('generates 5 chars from the safe alphabet', () => {
    const code = generateRoomCode((max) => Math.floor(Math.random() * max));
    expect(code).toHaveLength(5);
    expect(isValidCode(code)).toBe(true);
    expect(CODE_ALPHABET).toHaveLength(32);
  });
  it('normalizes user input', () => {
    expect(normalizeCode(' ab-c 23 ')).toBe('ABC23');
    expect(isValidCode('ABCD0')).toBe(false); // 0 not in alphabet
  });
});

describe('audio packets', () => {
  const header = {
    type: PACKET_TYPE_OPUS,
    streamId: 0xdeadbeef,
    sequence: 123456,
    captureTime: 1_765_000_000_123.456,
    sampleRate: 48000,
    channels: 2,
  };
  it('round-trips header and payload', () => {
    const payload = new Uint8Array([1, 2, 3, 4, 5]);
    const buf = encodeAudioPacket(header, payload);
    expect(buf.byteLength).toBe(PACKET_HEADER_BYTES + 5);
    const dec = decodeAudioPacket(buf)!;
    expect(dec.header).toEqual(header);
    expect(Array.from(dec.payload)).toEqual([1, 2, 3, 4, 5]);
  });
  it('works on a subarray view with a non-zero byteOffset', () => {
    const buf = encodeAudioPacket(header, new Uint8Array([9, 9]));
    const padded = new Uint8Array(buf.byteLength + 7);
    padded.set(buf, 7);
    expect(peekPacketHeader(padded.subarray(7))).toEqual(header);
  });
  it('rejects malformed packets', () => {
    expect(peekPacketHeader(new Uint8Array(10))).toBeNull();
    expect(peekPacketHeader(new Uint8Array(PACKET_HEADER_BYTES))).toBeNull(); // no payload
    const bad = encodeAudioPacket({ ...header, type: 7 }, new Uint8Array(4));
    expect(peekPacketHeader(bad)).toBeNull();
    const huge = encodeAudioPacket(header, new Uint8Array(5000));
    expect(peekPacketHeader(huge)).toBeNull();
    const nan = encodeAudioPacket({ ...header, captureTime: NaN }, new Uint8Array(4));
    expect(peekPacketHeader(nan)).toBeNull();
  });
});

describe('ClockEstimator', () => {
  it('recovers a known offset using the lowest-RTT samples', () => {
    const c = new ClockEstimator();
    const trueOffset = 5000.25; // server - client
    // noisy, asymmetric samples (large rtt) and clean samples
    for (let i = 0; i < 20; i++) {
      const sent = 1000 + i * 2000;
      const rtt = i % 4 === 0 ? 20 : 150 + i * 3;
      const asym = i % 4 === 0 ? 0 : rtt * 0.3;
      const server = sent + rtt / 2 + asym + trueOffset;
      c.addSample(sent, server, sent + rtt);
    }
    expect(c.ready).toBe(true);
    expect(Math.abs(c.offset - trueOffset)).toBeLessThan(1);
    expect(c.toServer(100)).toBeCloseTo(100 + c.offset);
  });
  it('ignores negative/invalid samples', () => {
    const c = new ClockEstimator();
    c.addSample(10, 5, 5);
    c.addSample(10, NaN, 20);
    expect(c.sampleCount).toBe(0);
  });
});

describe('CaptureClock', () => {
  it('produces evenly spaced timestamps despite arrival jitter', () => {
    const cc = new CaptureClock();
    const ts: number[] = [];
    let t = 100_000;
    for (let i = 0; i < 90; i++) {
      t += 20;
      ts.push(cc.next(t + (i % 3) * 4)); // jitter ≤ 8ms
    }
    for (let i = 1; i < ts.length; i++) expect(ts[i]! - ts[i - 1]!).toBeCloseTo(20, 6);
    expect(cc.realignments).toBe(0);
  });
  it('re-aligns when the audio clock drifts more than 15 ms', () => {
    const cc = new CaptureClock();
    let t = 0;
    for (let i = 0; i < 100; i++) cc.next((t += 20));
    // arrival suddenly 40ms behind the running count
    t += 40;
    let last = 0;
    for (let i = 0; i < 200; i++) last = cc.next((t += 20));
    expect(cc.realignments).toBeGreaterThan(0);
    // after re-alignment timestamps track real arrival (frame start = arrival - 20)
    expect(Math.abs(last - (t - 20))).toBeLessThan(15);
  });
});

describe('DriftController', () => {
  it('stays at rate 1 inside the dead zone', () => {
    const d = new DriftController();
    expect(d.update(0.5).rate).toBe(1);
  });
  it('speeds up when late and slows down when early, capped at ±0.4%', () => {
    const late = new DriftController();
    let r = late.update(30);
    for (let i = 0; i < 30; i++) r = late.update(30);
    expect(r.action).toBe('slew');
    expect(r.rate).toBeGreaterThan(1);
    expect(r.rate).toBeLessThanOrEqual(1.004 + 1e-9);
    const early = new DriftController();
    for (let i = 0; i < 30; i++) r = early.update(-30);
    expect(r.rate).toBeLessThan(1);
    expect(r.rate).toBeGreaterThanOrEqual(0.996 - 1e-9);
  });
  it('jumps only after sustained large error', () => {
    const d = new DriftController();
    expect(d.update(200).action).toBe('slew');
    expect(d.update(200).action).toBe('slew');
    expect(d.update(200).action).toBe('jump');
    const d2 = new DriftController();
    d2.update(200);
    d2.update(0); // a single glitch resets the counter
    expect(d2.update(200).action).toBe('slew');
  });
});

describe('chirp calibration DSP', () => {
  it('finds a chirp buried in noise at the right sample offset', () => {
    const sr = 48000;
    const chirp = makeChirp(sr);
    const rec = new Float32Array(sr * 2);
    let seed = 1;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 0xffffffff) * 2 - 1;
    for (let i = 0; i < rec.length; i++) rec[i] = rnd() * 0.05;
    const at = 31337;
    for (let i = 0; i < chirp.length; i++) rec[at + i]! += chirp[i]! * 0.2;
    const m = findChirp(rec, chirp)!;
    expect(m.index).toBe(at);
    expect(m.ratio).toBeGreaterThan(10);
  });
  it('reports a low ratio when there is no chirp', () => {
    const sr = 48000;
    const rec = new Float32Array(sr);
    let seed = 7;
    for (let i = 0; i < rec.length; i++) rec[i] = (((seed = (seed * 1664525 + 1013904223) >>> 0) / 0xffffffff) * 2 - 1) * 0.1;
    expect(findChirp(rec, makeChirp(sr))!.ratio).toBeLessThan(10);
  });
});

describe('client message validation', () => {
  it('accepts a valid join and rejects junk', () => {
    expect(
      clientMessageSchema.safeParse({
        t: 'join',
        code: 'ABCDE',
        deviceId: 'device-12345678',
        name: 'Pixel 8',
        role: 'listener',
      }).success,
    ).toBe(true);
    expect(clientMessageSchema.safeParse({ t: 'join', code: 'A' }).success).toBe(false);
    expect(clientMessageSchema.safeParse({ t: 'setDelay', delayMs: 99999 }).success).toBe(false);
    expect(clientMessageSchema.safeParse({ t: 'nope' }).success).toBe(false);
    expect(clientMessageSchema.safeParse({ t: 'setRoom', pin: '12' }).success).toBe(false);
  });
});
