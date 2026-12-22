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
  let cancelRequests = 0;
  const requested: string[] = [];
  await page.route('**/api/chatgpt/status', route => route.fulfill({ json: { connected } }));
  await page.route('**/api/chatgpt/sign-in', route => {
    signInRequests += 1;
    return route.fulfill({ json: { url: '/mock-chatgpt-sign-in', attemptId: 'connected-attempt' } });
  });
  await page.route('**/api/chatgpt/cancel-sign-in', route => {
    cancelRequests += 1;
    return route.fulfill({ json: {} });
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
  expect(cancelRequests).toBe(0);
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
  await page.route('**/api/chatgpt/sign-in', route =>
    route.fulfill({ json: { url: '/mock-chatgpt-sign-in', attemptId: 'active-attempt' } }));
  await page.route('**/api/chatgpt/cancel-sign-in', route => route.fulfill({ json: {} }));
  await context.route('**/mock-chatgpt-sign-in', route =>
    route.fulfill({ contentType: 'text/html', body: '<title>Waiting for sign-in</title>' }));

  await openAdd(page);
  await english(page).fill('draft');
  await translate(page).click();
  const popupOpened = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Continue with ChatGPT' }).click();
  const popup = await popupOpened;
  const closed = popup.waitForEvent('close');
  const canceled = page.waitForRequest('**/api/chatgpt/cancel-sign-in');
  await page.getByRole('button', { name: 'Cancel sign-in' }).click();
  await closed;
  expect((await canceled).postDataJSON()).toEqual({ attemptId: 'active-attempt' });
  await expect(translate(page)).toBeEnabled();
  await expect(english(page)).toHaveValue('draft');
});


test('cancels the broker attempt if sign-in is canceled before the popup URL arrives', async ({ page }) => {
  let releaseSignIn = () => {};
  const signInPending = new Promise<void>(resolve => { releaseSignIn = resolve; });
  await page.route('**/api/chatgpt/status', route => route.fulfill({ json: { connected: false } }));
  await page.route('**/api/chatgpt/sign-in', async route => {
    await signInPending;
    await route.fulfill({ json: { url: '/mock-chatgpt-sign-in', attemptId: 'delayed-attempt' } });
  });
  await page.route('**/api/chatgpt/cancel-sign-in', route => route.fulfill({ json: {} }));

  await openAdd(page);
  await english(page).fill('draft');
  await translate(page).click();
  const started = page.waitForRequest('**/api/chatgpt/sign-in');
  await page.getByRole('button', { name: 'Continue with ChatGPT' }).click();
  await started;
  await page.getByRole('button', { name: 'Cancel sign-in' }).click();
  const canceled = page.waitForRequest('**/api/chatgpt/cancel-sign-in');
  releaseSignIn();
  expect((await canceled).postDataJSON()).toEqual({ attemptId: 'delayed-attempt' });
  await expect(translate(page)).toBeEnabled();
});

test('cancels an expired browser sign-in', async ({ page, context }) => {
  await page.clock.install();
  await page.route('**/api/chatgpt/status', route => route.fulfill({ json: { connected: false } }));
  await page.route('**/api/chatgpt/sign-in', route =>
    route.fulfill({ json: { url: '/mock-chatgpt-sign-in', attemptId: 'expired-attempt' } }));
  await page.route('**/api/chatgpt/cancel-sign-in', route => route.fulfill({ json: {} }));
  await context.route('**/mock-chatgpt-sign-in', route =>
    route.fulfill({ contentType: 'text/html', body: '<title>Waiting for sign-in</title>' }));

  await openAdd(page);
  await english(page).fill('draft');
  await translate(page).click();
  const popupOpened = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Continue with ChatGPT' }).click();
  const popup = await popupOpened;
  await expect(popup).toHaveTitle('Waiting for sign-in');
  const canceled = page.waitForRequest('**/api/chatgpt/cancel-sign-in');
  await page.clock.fastForward(300_001);
  expect((await canceled).postDataJSON()).toEqual({ attemptId: 'expired-attempt' });
  await expect(page.getByRole('alert')).toContainText('ChatGPT sign-in timed out');
});

test('links to ChatGPT usage when the account reaches its limit', async ({ page }) => {
  await page.route('**/api/chatgpt/status', route => route.fulfill({ json: { connected: true } }));
  await page.route('**/api/chatgpt/translate', route =>
    route.fulfill({ status: 429, json: { code: 'USAGE_LIMIT' } }));

  await openAdd(page);
  await english(page).fill('house');
  await translate(page).click();
  await expect(page.getByRole('alert')).toContainText('You’ve reached a ChatGPT usage limit');
  await expect(page.getByRole('link', { name: 'View ChatGPT usage' }))
    .toHaveAttribute('href', 'https://chatgpt.com/settings/usage');
});

test('forgets the saved ChatGPT account after the session expires', async ({ page }) => {
  let connected = true;
  let hasRegistration = true;
  await page.route('**/api/chatgpt/status', route => route.fulfill({ json: { connected, hasRegistration } }));
  await page.route('**/api/chatgpt/translate', route => {
    connected = false;
    return route.fulfill({ status: 401, json: { code: 'SIGN_IN_REQUIRED' } });
  });
  await page.route('**/api/chatgpt/disconnect', route => {
    hasRegistration = false;
    return route.fulfill({ status: 204 });
  });

  await openAdd(page);
  await expect(page.getByRole('button', { name: 'Disconnect ChatGPT' })).toBeVisible();
  await english(page).fill('draft');
  await translate(page).click();
  await expect(page.getByRole('alert')).toContainText('sign in to ChatGPT again');
  const forget = page.getByRole('button', { name: 'Forget ChatGPT account' });
  const disconnected = page.waitForResponse(response => response.url().endsWith('/api/chatgpt/disconnect'));
  await forget.click();
  expect((await disconnected).status()).toBe(204);
  await expect(forget).toHaveCount(0);
  await expect(english(page)).toHaveValue('draft');
  await translate(page).click();
  await expect(page.getByRole('dialog', { name: 'Translate with ChatGPT' })).toBeVisible();
});

test('shows the saved account action after a failed sign-in', async ({ page, context }) => {
  let hasRegistration = false;
  await page.route('**/api/chatgpt/status', route => route.fulfill({
    json: { connected: false, hasRegistration, signInError: hasRegistration ? 'SIGN_IN_FAILED' : undefined },
  }));
  await page.route('**/api/chatgpt/sign-in', route =>
    route.fulfill({ json: { url: '/mock-chatgpt-sign-in', attemptId: 'failed-attempt' } }));
  await page.route('**/api/chatgpt/cancel-sign-in', route => route.fulfill({ json: {} }));
  await context.route('**/mock-chatgpt-sign-in', route => {
    hasRegistration = true;
    return route.fulfill({ contentType: 'text/html', body: '<title>Sign-in failed</title>' });
  });

  await openAdd(page);
  const forget = page.getByRole('button', { name: 'Forget ChatGPT account' });
  await expect(forget).toHaveCount(0);
  await english(page).fill('draft');
  await translate(page).click();
  await page.getByRole('button', { name: 'Continue with ChatGPT' }).click();
  await expect(page.getByRole('alert')).toContainText('Couldn’t sign in to ChatGPT');
  await expect(forget).toBeVisible();
});
