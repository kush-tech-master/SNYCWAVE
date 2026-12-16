import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'retain-on-failure',
    launchOptions: { args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream'] },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'npm run dev -w @syncwave/server',
      url: 'http://127.0.0.1:4000/healthz',
      reuseExistingServer: true,
      env: {
        RATE_LIMIT_SCALE: '1000',
        STORE: process.env.STORE ?? 'memory',
        LAN_DISCOVERY: '1',
        ...(process.env.TEST_MONGODB_URI
          ? { MONGODB_URI: process.env.TEST_MONGODB_URI, MONGODB_DB: 'syncwave_e2e', JWT_SECRET: 'e2e-secret-e2e-secret-e2e-secret-0123456789' }
          : {}),
      },
    },
    { command: 'npm run dev -w @syncwave/web', url: 'http://localhost:3000', reuseExistingServer: true },
  ],
});
