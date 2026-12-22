import { expect, test } from '@playwright/test';

test('opens offline with saved words and no local translation service', async ({ page, context }) => {
  const api: string[] = [];
  page.on('request', req => { if (req.url().includes('/api/')) api.push(req.url()); });
  await page.goto('./');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Add Word', exact: true }).click();
  await expect(page.getByText('Copy prompt for ChatGPT')).toBeDisabled();
  await page.locator('#english').fill('home');
  await expect(page.getByText('Copy prompt for ChatGPT')).toBeEnabled();
  await page.locator('#ukrainian').fill('дім');
  await page.getByRole('button', { name: 'Save Word' }).click();
  await expect(page.getByText('дім')).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Show Translation' }).click();
  await expect(page.getByText('дім')).toBeVisible();
  await page.getByRole('button', { name: 'Dictionary' }).click();
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByText('Copy backup')).toBeVisible();
  expect(api).toEqual([]);
});
