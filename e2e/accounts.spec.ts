import { expect, test } from '@playwright/test';

test('register, save a room, start it, and re-enter it with the same code', async ({ page, request }) => {
  const features = await request.get('http://127.0.0.1:4000/api/features');
  const { accounts } = (await features.json()) as { accounts: boolean };
  test.skip(!accounts, 'server is running without MONGODB_URI');

  const email = `e2e-${Date.now()}@example.com`;
  await page.goto('/register');
  await page.getByLabel('Your name').fill('E2E Tester');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('a long test password');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/account$/);

  await page.getByLabel('Name', { exact: true }).fill('Living room');
  await page.getByRole('button', { name: 'Save room' }).click();
  const chip = page.locator('[data-testid^="saved-"]').first();
  await expect(chip).toContainText('Living room');
  const code = (await chip.getAttribute('data-testid'))!.replace('saved-', '');
  expect(code).toHaveLength(5);

  await chip.getByRole('button', { name: 'Start' }).click();
  await expect(page).toHaveURL(new RegExp(`/host/${code}$`));
  await expect(page.getByText(code).first()).toBeVisible();

  // signed-in owner can start the same room again and gets the same code
  await page.goto('/account');
  await page.locator(`[data-testid="saved-${code}"]`).getByRole('button', { name: 'Start' }).click();
  await expect(page).toHaveURL(new RegExp(`/host/${code}$`));

  // the session survives a reload (cookie + refresh), and sign-out ends it
  await page.goto('/account');
  await expect(page.locator(`[data-testid="saved-${code}"]`)).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.goto('/account');
  await expect(page).toHaveURL(/\/login$/);
});
