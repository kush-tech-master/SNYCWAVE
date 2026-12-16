import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

/** Records, for every audio chunk scheduled on a page, the wall-clock moment its first loud sample is *heard*. */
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
          if (heard - lastLoudEnd > 300) w.__onsets.push(heard); // new beep (beeps are ≥ 1 s apart)
          lastLoudEnd = heard;
        }
      }
    } catch {
      /* instrumentation must never break playback */
    }
    return orig.call(this, when, ...rest);
  };
};

async function newListener(browser: Browser, code: string, name: string, instrument = false, query = '') {
  const ctx: BrowserContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
  const page = await ctx.newPage();
  if (instrument) await page.addInitScript(INSTRUMENT);
  await page.goto(`/room/${code}?debug${query}`);
  await page.getByLabel('Your device name').fill(name);
  await page.getByRole('button', { name: /Join & turn on sound/ }).click();
  return { ctx, page };
}

async function startHost(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Start a room' }).click();
  await page.waitForURL(/\/host\/[A-Z0-9]{5}/);
  const code = page.url().match(/\/host\/([A-Z0-9]{5})/)![1]!;
  await page.goto(`/host/${code}?debug`);
  await expect(page.getByText('Connected', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Play test beeps instead' }).click();
  await expect(page.getByText('LIVE')).toBeVisible();
  return code;
}

test('host streams test tone; listeners play in sync; mute/unmute; reconnect keeps state', async ({ browser }) => {
  const hostCtx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const host = await hostCtx.newPage();
  const code = await startHost(host);

  const a = await newListener(browser, code, 'Phone A', true);
  const b = await newListener(browser, code, 'Phone B', true);

  await expect(a.page.getByText('Playing in sync')).toBeVisible({ timeout: 30_000 });
  await expect(b.page.getByText('Playing in sync')).toBeVisible({ timeout: 30_000 });
  await expect(host.getByText('Phone A')).toBeVisible();
  await expect(host.getByText('Phone B')).toBeVisible();

  // ---- independent sync measurement: when is each beep actually heard on each phone?
  await a.page.waitForFunction(() => (window as unknown as { __onsets: number[] }).__onsets.length >= 4, null, { timeout: 30_000 });
  await b.page.waitForFunction(() => (window as unknown as { __onsets: number[] }).__onsets.length >= 4, null, { timeout: 30_000 });
  const oa = await a.page.evaluate(() => (window as unknown as { __onsets: number[] }).__onsets);
  const ob = await b.page.evaluate(() => (window as unknown as { __onsets: number[] }).__onsets);
  const diffs: number[] = [];
  for (const x of oa) {
    const nearest = ob.reduce((m, y) => (Math.abs(y - x) < Math.abs(m - x) ? y : m), ob[0]!);
    if (Math.abs(nearest - x) < 400) diffs.push(nearest - x);
  }
  console.log('beep onset differences A↔B (ms):', diffs.map((d) => d.toFixed(2)).join(', '));
  expect(diffs.length).toBeGreaterThanOrEqual(3);
  for (const d of diffs.slice(1)) expect(Math.abs(d)).toBeLessThan(20); // plan target: < 20 ms

  // ---- mute one device from the host console
  const rowB = host.getByTestId('device-Phone B');
  await rowB.getByRole('button', { name: 'Mute Phone B' }).click();
  await expect(b.page.getByText('Muted by host')).toBeVisible();
  await expect(a.page.getByText('Playing in sync')).toBeVisible();
  await rowB.getByRole('button', { name: 'Unmute Phone B' }).click();
  await expect(b.page.getByText('Playing in sync')).toBeVisible({ timeout: 15_000 });

  // ---- mute everyone else, then restore
  await host.getByRole('button', { name: 'Mute everyone else' }).click();
  await expect(a.page.getByText('Muted by host')).toBeVisible();
  await expect(b.page.getByText('Muted by host')).toBeVisible();
  await host.getByRole('button', { name: 'Unmute everyone' }).click();
  await expect(a.page.getByText('Playing in sync')).toBeVisible({ timeout: 15_000 });

  // ---- reconnect: drop B's socket, it must come back and keep its (muted) state
  await host.getByRole('button', { name: 'Mute everyone else' }).click();
  await expect(b.page.getByText('Muted by host')).toBeVisible();
  await b.page.evaluate(() => (window as unknown as { __sw: { debugDrop(): void } }).__sw.debugDrop());
  await expect(b.page.getByText('Reconnecting…')).toBeVisible();
  await expect(b.page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(b.page.getByText('Muted by host')).toBeVisible();

  // ---- admin reconnect: stream announcement is re-sent after the host's socket drops
  await host.getByRole('button', { name: 'Unmute everyone' }).click();
  await host.evaluate(() => (window as unknown as { __sw: { debugDrop(): void } }).__sw.debugDrop());
  await expect(a.page.getByText('Playing in sync')).toBeVisible({ timeout: 25_000 });

  // ---- kick
  const rowA = host.getByTestId('device-Phone A');
  await rowA.getByRole('button', { name: 'Settings for Phone A' }).click();
  await host.getByRole('button', { name: 'Remove' }).click();
  await expect(a.page.getByText('removed this device')).toBeVisible();

  await Promise.all([a.ctx.close(), b.ctx.close(), hostCtx.close()]);
});

test('join with wrong code shows not found; PIN-protected room asks for the PIN', async ({ browser, page }) => {
  await page.goto('/room/ZZZZZ');
  await expect(page.getByText(/doesn’t exist/)).toBeVisible();

  const hostCtx = await browser.newContext();
  const host = await hostCtx.newPage();
  await host.goto('/');
  await host.getByRole('button', { name: 'Show room options' }).click();
  await host.getByLabel('Room PIN (optional)').fill('4321');
  await host.getByRole('button', { name: 'Start a room' }).click();
  await host.waitForURL(/\/host\//);
  const code = host.url().match(/\/host\/([A-Z0-9]{5})/)![1]!;

  const l = await browser.newContext();
  const lp = await l.newPage();
  await lp.goto(`/room/${code}`);
  await expect(lp.getByLabel('Room PIN')).toBeVisible();
  await lp.getByLabel('Room PIN').fill('9999');
  await lp.getByRole('button', { name: /Join & turn on sound/ }).click();
  await expect(lp.getByText('Wrong or missing PIN')).toBeVisible();
  await Promise.all([l.close(), hostCtx.close()]);
});

const onsetsOf = (page: Page) => page.evaluate(() => (window as unknown as { __onsets: number[] }).__onsets);
const pairDiffs = (x: number[], y: number[]) => {
  const out: number[] = [];
  for (const a of x) {
    const n = y.reduce((m, v) => (Math.abs(v - a) < Math.abs(m - a) ? v : m), y[0]!);
    if (Math.abs(n - a) < 400) out.push(n - a);
  }
  return out;
};

test('WASM Opus fallback decoder and a degraded network stay in sync with a normal listener', async ({ browser }) => {
  const hostCtx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const host = await hostCtx.newPage();
  const code = await startHost(host);

  const normal = await newListener(browser, code, 'Normal', true);
  // WASM decoder (what plain-HTTP LAN phones / old Safari use) + 150 ms latency, 60 ms jitter, 2% loss
  const rough = await newListener(browser, code, 'Rough', true, '&wasm&netsim=delay:150,jitter:60,loss:2');

  for (const l of [normal, rough]) {
    await expect(l.page.getByText('Playing in sync')).toBeVisible({ timeout: 30_000 });
    await l.page.waitForFunction(() => (window as unknown as { __onsets: number[] }).__onsets.length >= 6, null, { timeout: 40_000 });
  }
  const decoder = await rough.page.evaluate(() => (window as unknown as { __sw: { getSnapshot(): { decoder: string } } }).__sw.getSnapshot().decoder);
  expect(decoder).toBe('wasm');
  const diffs = pairDiffs(await onsetsOf(normal.page), await onsetsOf(rough.page));
  console.log('normal↔rough (wasm + netsim) onset differences (ms):', diffs.map((d) => d.toFixed(2)).join(', '));
  expect(diffs.length).toBeGreaterThanOrEqual(4);
  for (const d of diffs.slice(1)) expect(Math.abs(d)).toBeLessThan(20);
  await Promise.all([normal.ctx.close(), rough.ctx.close(), hostCtx.close()]);
});
