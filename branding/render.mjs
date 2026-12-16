import { chromium } from 'playwright';
import fs from 'node:fs';
const jobs = [
  ['branding/icon.svg', 'branding/icon-1024.png', 1024, 1024],
  ['branding/cover.svg', 'branding/cover.png', 1600, 900],
  ['branding/icon.svg', 'branding/icon-512.png', 512, 512],
];
const b = await chromium.launch();
for (const [src, out, w, h] of jobs) {
  const p = await b.newPage({ viewport: { width: w, height: h } });
  const svg = fs.readFileSync(src, 'utf8');
  await p.setContent(`<html><body style="margin:0">${svg.replace(/width="\d+" height="\d+"/, `width="${w}" height="${h}"`)}</body></html>`);
  await p.screenshot({ path: out, omitBackground: false });
}
await b.close();
