import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import { expect, test } from '@playwright/test';

// A browser hosts (WebCodecs Opus encoder); the Swift listener core used by the iPhone app joins the same room,
// decodes with the system Opus codec and plays into memory. Needs `swift` (macOS with Xcode command line tools).
const pkg = path.resolve(__dirname, '../apps/ios/SyncWaveKit');
let haveSwift = true;
try {
  execFileSync('swift', ['--version'], { stdio: 'ignore' });
} catch {
  haveSwift = false;
}
test.skip(!haveSwift, 'swift toolchain not installed');

test('a room hosted from the browser is played by the native (Swift) listener', async ({ browser }) => {
  test.setTimeout(240_000);
  execFileSync('swift', ['build', '--package-path', pkg, '--product', 'listener-smoke'], { stdio: 'ignore' });

  const ctx = await browser.newContext();
  const host = await ctx.newPage();
  await host.goto('/');
  await host.getByRole('button', { name: 'Start a room' }).click();
  await host.waitForURL(/\/host\/[A-Z0-9]{5}/);
  const code = host.url().match(/\/host\/([A-Z0-9]{5})/)![1]!;
  await expect(host.getByText('Connected', { exact: true }).first()).toBeVisible();
  await host.getByRole('button', { name: 'Play test beeps instead' }).click();
  await expect(host.getByText('LIVE')).toBeVisible();

  const out = await new Promise<string>((resolve, reject) => {
    const p = spawn('swift', ['run', '--skip-build', '--package-path', pkg, 'listener-smoke', 'http://127.0.0.1:4000', code, '9']);
    let buf = '';
    p.stdout.on('data', (d) => (buf += d));
    p.on('error', reject);
    p.on('exit', () => resolve(buf));
  });
  const line = out.split('\n').find((l) => l.startsWith('{') && l.includes('"ok"'));
  expect(line, `listener output: ${out}`).toBeTruthy();
  const r = JSON.parse(line!) as { ok: boolean; loudWindows: number; blocksWithAudio: number; jumps: number; meanRms: number; error?: string };
  console.log('native listener result:', line);
  expect(r.ok, r.error).toBe(true);
  // the host's test tone is a beep every second: the listener must have produced audio for a good part of the run
  expect(r.blocksWithAudio).toBeGreaterThan(300);
  expect(r.meanRms).toBeGreaterThan(0.05);
  expect(r.jumps).toBeLessThanOrEqual(1);

  await host.getByRole('button', { name: 'Stop sharing' }).click();
  await ctx.close();
});
