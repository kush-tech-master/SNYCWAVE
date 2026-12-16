import { expect, test, type Browser, type BrowserContext } from '@playwright/test';

/** 16-bit mono 48 kHz WAV: a 60 ms 1 kHz beep at the start of every second. */
function beepWav(seconds: number): Buffer {
  const sr = 48000;
  const n = sr * seconds;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  const len = Math.round(sr * 0.06);
  for (let s = 0; s < seconds; s++) {
    for (let i = 0; i < len; i++) {
      const env = Math.min(1, i / (sr * 0.003)) * Math.min(1, (len - i) / (sr * 0.01));
      buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 1000 * i) / sr) * 0.6 * env * 32767), 44 + (s * sr + i) * 2);
    }
  }
  return buf;
}

const INSTRUMENT = () => {
  const w = window as unknown as { __onsets: number[] };
  w.__onsets = [];
  const orig = AudioBufferSourceNode.prototype.start;
  let lastLoudEnd = -1e9;
  AudioBufferSourceNode.prototype.start = function (when = 0, ...rest: [number?, number?]) {
    try {
      const buf = this.buffer;
      if (buf && buf.length >= 480) {
        const d = buf.getChannelData(0);
        let first = -1;
        for (let i = 0; i < d.length; i++) {
          if (Math.abs(d[i]!) > 0.15) {
            first = i;
            break;
          }
        }
        if (first >= 0) {
          const ts = this.context.getOutputTimestamp();
          const heard = performance.timeOrigin + ts.performanceTime! + (when - ts.contextTime!) * 1000 + (first / buf.sampleRate) * 1000;
          if (heard - lastLoudEnd > 300) w.__onsets.push(heard);
          lastLoudEnd = heard;
        }
      }
    } catch {
      /* never break playback */
    }
    return orig.call(this, when, ...rest);
  };
};

async function listener(browser: Browser, code: string, name: string) {
  const ctx: BrowserContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
  const page = await ctx.newPage();
  await page.addInitScript(INSTRUMENT);
  await page.goto(`/room/${code}?debug`);
  await page.getByLabel('Your device name').fill(name);
  await page.getByRole('button', { name: /Join & turn on sound/ }).click();
  return { ctx, page };
}

test('an Android-sized phone hosts by streaming a file; listeners stay in sync', async ({ browser }) => {
  const hostCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  });
  const host = await hostCtx.newPage();
  await host.goto('/');
  await host.getByRole('button', { name: 'Start a room' }).click();
  await host.waitForURL(/\/host\/[A-Z0-9]{5}/);
  const code = host.url().match(/\/host\/([A-Z0-9]{5})/)![1]!;
  await host.goto(`/host/${code}?debug`);
  await expect(host.getByText('Connected', { exact: true }).first()).toBeVisible();

  // phones cannot share a tab, but the file mode must be offered
  await expect(host.getByText(/can’t share other apps’ audio/)).toBeVisible();
  await expect(host.getByRole('button', { name: 'Share a tab' })).toBeDisabled();
  await host.getByTestId('file-source-input').setInputFiles({ name: 'beeps.wav', mimeType: 'audio/wav', buffer: beepWav(40) });
  await host.getByRole('button', { name: 'Stream this file' }).click();
  await expect(host.getByText('LIVE')).toBeVisible();

  const a = await listener(browser, code, 'Phone A');
  const b = await listener(browser, code, 'Phone B');
  await expect(a.page.getByText('Playing in sync')).toBeVisible({ timeout: 30_000 });
  await expect(b.page.getByText('Playing in sync')).toBeVisible({ timeout: 30_000 });

  const enough = () => (window as unknown as { __onsets: number[] }).__onsets.length >= 5;
  await a.page.waitForFunction(enough, null, { timeout: 30_000 });
  await b.page.waitForFunction(enough, null, { timeout: 30_000 });
  const oa = await a.page.evaluate(() => (window as unknown as { __onsets: number[] }).__onsets);
  const ob = await b.page.evaluate(() => (window as unknown as { __onsets: number[] }).__onsets);
  const diffs: number[] = [];
  for (const x of oa) {
    const nearest = ob.reduce((m, y) => (Math.abs(y - x) < Math.abs(m - x) ? y : m), ob[0]!);
    if (Math.abs(nearest - x) < 400) diffs.push(nearest - x);
  }
  console.log('file-host beep onset differences A↔B (ms):', diffs.map((d) => d.toFixed(2)).join(', '));
  expect(diffs.length).toBeGreaterThanOrEqual(4);
  for (const d of diffs.slice(1)) expect(Math.abs(d)).toBeLessThan(20);

  // pause from the host: listeners keep the stream but hear silence; seeking must not break it
  await host.getByRole('button', { name: 'Pause file' }).click();
  await expect(host.getByRole('button', { name: 'Play file' })).toBeVisible();
  await host.getByRole('button', { name: 'Play file' }).click();
  await expect(a.page.getByText('Playing in sync')).toBeVisible();

  // stopping the share ends the stream for listeners
  await host.getByRole('button', { name: 'Stop sharing' }).click();
  await expect(host.getByText('LIVE')).toBeHidden();

  await Promise.all([a.ctx.close(), b.ctx.close(), hostCtx.close()]);
});
