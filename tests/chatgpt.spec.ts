import { expect, test, type Page } from '@playwright/test';

const translate = (page: Page) => page.getByRole('button', { name: 'Suggest translations with ChatGPT' });
const english = (page: Page) => page.getByLabel('English', { exact: true });
const ukrainian = (page: Page) => page.getByLabel('Ukrainian', { exact: true });

async function openAdd(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Add Word', exact: true }).click();
}

test('asks before signing in, suggests choices, and lets them be edited before saving', async ({ page, context }) => {
  let connected = false;
  let signInRequests = 0;
  const requested: string[] = [];
  await page.route('**/api/chatgpt/status', route => route.fulfill({ json: { connected } }));
  await page.route('**/api/chatgpt/sign-in', route => {
    signInRequests += 1;
    return route.fulfill({ json: { url: '/mock-chatgpt-sign-in' } });
  });
  await context.route('**/mock-chatgpt-sign-in', route => {
    connected = true;
    return route.fulfill({ contentType: 'text/html', body: '<title>Signed in</title>' });
  });
  await page.route('**/api/chatgpt/translate', route => {
    const body = route.request().postDataJSON();
    expect(body).toEqual({ english: 'to run' });
    requested.push(body.english);
    return route.fulfill({ json: { options: ['бігти', 'керувати'] } });
  });
  await page.route('**/api/chatgpt/disconnect', route => {
    connected = false;
    return route.fulfill({ status: 204 });
  });

  await openAdd(page);
  await expect(translate(page)).toBeDisabled();
  await english(page).fill('   ');
  await expect(translate(page)).toBeDisabled();
  await english(page).fill(' to run ');
  await translate(page).click();

  const dialog = page.getByRole('dialog', { name: 'Translate with ChatGPT' });
  await expect(dialog).toContainText('sends the English word or phrase to OpenAI');
  await expect(dialog).toContainText('ChatGPT usage limits');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(signInRequests).toBe(0);
  expect(requested).toEqual([]);

  await translate(page).click();
  await dialog.getByRole('button', { name: 'Continue with ChatGPT' }).click();
  await expect(page.getByRole('list', { name: 'Suggested Ukrainian translations' }).getByRole('button')).toHaveCount(2);
  expect(signInRequests).toBe(1);
  expect(requested).toEqual(['to run']);
  await expect(ukrainian(page)).toHaveValue('');
  await page.getByRole('button', { name: 'керувати' }).click();
  await expect(ukrainian(page)).toHaveValue('керувати');
  await expect(page.getByRole('heading', { name: 'Add Word' })).toBeVisible();

  await ukrainian(page).fill('керувати справою');
  await page.getByRole('button', { name: 'Save Word' }).click();
  await expect(page.getByText('керувати справою')).toBeVisible();
  await page.getByRole('button', { name: 'Edit to run' }).click();
  await translate(page).click();
  await page.getByRole('button', { name: 'бігти' }).click();
  await expect(ukrainian(page)).toHaveValue('бігти');
  await expect(page.getByRole('heading', { name: 'Edit Word' })).toBeVisible();

  await page.getByRole('button', { name: 'Disconnect ChatGPT' }).click();
  await expect(page.getByRole('button', { name: 'Disconnect ChatGPT' })).toHaveCount(0);
  await translate(page).click();
  await expect(dialog).toBeVisible();
});

test('ignores an old response after English changes and clears choices after manual editing', async ({ page }) => {
  let releaseOld = () => {};
  const oldResponse = new Promise<void>(resolve => { releaseOld = resolve; });
  await page.route('**/api/chatgpt/status', route => route.fulfill({ json: { connected: true } }));
  await page.route('**/api/chatgpt/translate', async route => {
    const { english } = route.request().postDataJSON();
    if (english === 'book') {
      await oldResponse;
      return route.fulfill({ json: { options: ['книга'] } });
    }
    return route.fulfill({ json: { options: ['сторінка', 'аркуш', 'сторінка'] } });
  });

  await openAdd(page);
  await english(page).fill('book');
  const sent = page.waitForRequest(request => request.url().endsWith('/api/chatgpt/translate'));
  await translate(page).click();
  await sent;
  await expect(page.getByRole('status').filter({ hasText: 'Finding Ukrainian translations' })).toBeVisible();
  await english(page).fill('page');
  await translate(page).click();
  const choices = page.getByRole('list', { name: 'Suggested Ukrainian translations' });
  await expect(choices.getByRole('button')).toHaveCount(2);
  releaseOld();
  await expect(choices).not.toContainText('книга');
  await ukrainian(page).fill('сторінка');
  await expect(choices).toHaveCount(0);
});

test('keeps manual save available when the model is unavailable or the device is offline', async ({ page, context }) => {
  await page.route('**/api/chatgpt/status', route => route.fulfill({ json: { connected: true } }));
  await page.route('**/api/chatgpt/translate', route =>
    route.fulfill({ status: 403, json: { code: 'MODEL_UNAVAILABLE' } }));

  await openAdd(page);
  await english(page).fill('house');
  await translate(page).click();
  await expect(page.getByRole('alert')).toContainText('Luna Medium isn’t available for this account');

  await context.setOffline(true);
  await page.unroute('**/api/chatgpt/status');
  await translate(page).click();
  await expect(page.getByRole('alert')).toContainText('Connect to the internet');
  await ukrainian(page).fill('будинок');
  await page.getByRole('button', { name: 'Save Word' }).click();
  await expect(page.getByText('будинок')).toBeVisible();
});

test('can cancel an unfinished browser sign-in and keep the draft', async ({ page, context }) => {
  await page.route('**/api/chatgpt/status', route => route.fulfill({ json: { connected: false } }));
  await page.route('**/api/chatgpt/sign-in', route => route.fulfill({ json: { url: '/mock-chatgpt-sign-in' } }));
  await context.route('**/mock-chatgpt-sign-in', route =>
    route.fulfill({ contentType: 'text/html', body: '<title>Waiting for sign-in</title>' }));

  await openAdd(page);
  await english(page).fill('draft');
  await translate(page).click();
  const popupOpened = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Continue with ChatGPT' }).click();
  const popup = await popupOpened;
  const closed = popup.waitForEvent('close');
  await page.getByRole('button', { name: 'Cancel sign-in' }).click();
  await closed;
  await expect(translate(page)).toBeEnabled();
  await expect(english(page)).toHaveValue('draft');
});
