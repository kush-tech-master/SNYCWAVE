import { expect, test } from '@playwright/test';

// Chromium's fake capture device emits a repeating beep, standing in for a virtual cable such as BlackHole.
test.use({
  launchOptions: {
    args: [
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
    ],
  },
});

test('host streams an audio input device; a listener plays it in sync', async ({ browser }) => {
  const hostCtx = await browser.newContext({ permissions: ['microphone'] });
  const host = await hostCtx.newPage();
  await host.goto('/');
  await host.getByRole('button', { name: 'Start a room' }).click();
  await host.waitForURL(/\/host\/[A-Z0-9]{5}/);
  const code = host.url().match(/\/host\/([A-Z0-9]{5})/)![1]!;
  await expect(host.getByText('Connected', { exact: true }).first()).toBeVisible();

  const unlock = host.getByRole('button', { name: 'Show my input devices' });
  if (await unlock.isVisible()) await unlock.click();
  await host.getByRole('button', { name: 'Stream this input' }).click();
  await expect(host.getByText('LIVE')).toBeVisible();

  const lctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
  const l = await lctx.newPage();
  await l.goto(`/room/${code}`);
  await l.getByLabel('Your device name').fill('Phone');
  await l.getByRole('button', { name: /Join & turn on sound/ }).click();
  await expect(l.getByText('Playing in sync')).toBeVisible({ timeout: 30_000 });

  await host.getByRole('button', { name: 'Stop sharing' }).click();
  await expect(host.getByText('LIVE')).toBeHidden();
  await Promise.all([lctx.close(), hostCtx.close()]);
});
