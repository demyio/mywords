import { expect, test } from '@playwright/test';

test('opens offline with saved words and lets users enter translations manually', async ({ page, context }) => {
  const requests: string[] = [];
  page.on('request', request => {
    if (request.url().endsWith('/translate')) requests.push(request.url());
  });
  await page.goto('./#access=' + 'a'.repeat(64));
  await expect(page).toHaveURL('./');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);

  await context.setOffline(true);
  await page.getByRole('button', { name: 'Add Word', exact: true }).click();
  const suggest = page.getByRole('button', { name: 'Suggest translations' });
  await expect(suggest).toBeDisabled();
  await page.getByLabel('English', { exact: true }).fill('home');
  await suggest.click();
  await expect(page.getByRole('alert')).toContainText('Connect to the internet for suggestions');
  await page.getByLabel('Ukrainian', { exact: true }).fill('дім');
  await page.getByRole('button', { name: 'Save Word' }).click();
  await expect(page.getByText('дім')).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Show Translation' }).click();
  await expect(page.getByText('дім')).toBeVisible();
  await page.getByRole('button', { name: 'Dictionary' }).click();
  await expect(page.getByRole('heading', { name: 'Dictionary' })).toBeVisible();
  expect(requests).toEqual([]);
});
