// Generates the PWA PNG icons (no image dependencies): dark tile with gradient waveform bars.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const out = join(dirname(fileURLToPath(import.meta.url)), '../apps/web/public/icons');
mkdirSync(out, { recursive: true });

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};

function png(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const bars = [0.24, 0.47, 0.68, 0.4, 0.55, 0.2].map((h, i) => ({ x: 0.18 + i * 0.128, h }));
  const bw = 0.07;
  const lerp = (a, b, t) => Math.round(a + (b - a) * t);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      let r = 10, g = 12, b = 20;
      for (const bar of bars) {
        const cx = bar.x + bw / 2;
        const halfH = bar.h / 2;
        const dx = Math.abs(u - cx) - (bw / 2 - bw / 2);
        const dy = Math.abs(v - 0.5);
        // capsule distance
        const px = Math.max(0, Math.abs(u - cx) - 0);
        const inX = Math.abs(u - cx) <= bw / 2;
        const capY = halfH - bw / 2;
        let inside = false;
        if (inX) {
          if (dy <= capY) inside = true;
          else inside = Math.hypot(u - cx, dy - capY) <= bw / 2;
        }
        void dx; void px;
        if (inside) {
          const t = (u + v) / 2;
          r = lerp(139, 45, t); g = lerp(123, 212, t); b = lerp(255, 191, t);
        }
      }
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const s of [192, 512]) writeFileSync(join(out, `icon-${s}.png`), png(s));
console.log('icons written to', out);
