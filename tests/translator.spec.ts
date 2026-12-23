import { expect, test, type Page, type Route } from '@playwright/test';

const access = 'a'.repeat(64);
const replacement = 'b'.repeat(64);
const suggest = (page: Page) => page.getByRole('button', { name: 'Suggest translations' });
const english = (page: Page) => page.getByLabel('English', { exact: true });
const ukrainian = (page: Page) => page.getByLabel('Ukrainian', { exact: true });
const choices = (page: Page) => page.getByRole('list', { name: 'Suggested Ukrainian translations' });
const settings = (page: Page) => page.getByRole('dialog', { name: 'Translation Settings' });

async function openEditor(page: Page, url = '/') {
  await page.goto(url);
  await page.getByRole('button', { name: 'Add Word', exact: true }).click();
}

async function mockTranslator(page: Page, handler: (route: Route) => Promise<void>) {
  await page.route('**/translate', async route => {
    if (route.request().method() === 'OPTIONS') {
      return route.fulfill({
        status: 204,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'POST',
          'access-control-allow-headers': 'authorization, content-type',
        },
      });
    }
    return handler(route);
  });
}

function reply(route: Route, status: number, options: string[] = []) {
  return route.fulfill({ status, json: { options }, headers: { 'access-control-allow-origin': '*' } });
}

test('imports access once and lets a suggestion be edited before saving', async ({ page }) => {
  let requests = 0;
  await mockTranslator(page, route => {
    requests += 1;
    expect(route.request().method()).toBe('POST');
    expect(route.request().headers().authorization).toBe('Bearer ' + access);
    expect(route.request().postDataJSON()).toEqual({ text: 'to run' });
    return reply(route, 200, ['бігти', ' керувати ', 'бігти', ' ', 'керувати']);
  });

  await openEditor(page, '/#access=' + access);
  await expect(page).toHaveURL('/');
  await expect(suggest(page)).toBeDisabled();
  await english(page).fill('   ');
  await expect(suggest(page)).toBeDisabled();
  expect(requests).toBe(0);

  await openEditor(page);
  await expect(page.getByRole('button', { name: 'Settings' })).toHaveCount(0);
  await english(page).fill(' to run ');
  await suggest(page).click();
  await expect(choices(page).getByRole('button')).toHaveText(['бігти', 'керувати']);
  await expect(ukrainian(page)).toHaveValue('');

  await choices(page).getByRole('button', { name: 'керувати' }).click();
  await expect(ukrainian(page)).toBeFocused();
  await expect(ukrainian(page)).toHaveValue('керувати');
  await expect(choices(page)).toHaveCount(0);
  await ukrainian(page).fill('керувати справою');
  await page.getByRole('button', { name: 'Save Word' }).click();
  await expect(page.getByText('керувати справою')).toBeVisible();

  await page.getByRole('button', { name: 'Edit to run' }).click();
  await suggest(page).click();
  await choices(page).getByRole('button', { name: 'бігти' }).click();
  await expect(ukrainian(page)).toHaveValue('бігти');
  await expect(page.getByRole('heading', { name: 'Edit Word' })).toBeVisible();
  expect(requests).toBe(2);
});

test('opens settings without access and accepts a replacement after a rejection', async ({ page }) => {
  const requested: string[] = [];
  await mockTranslator(page, route => {
    const authorization = route.request().headers().authorization;
    requested.push(authorization);
    return authorization === 'Bearer ' + replacement
      ? reply(route, 200, ['чернетка'])
      : reply(route, 401);
  });

  await openEditor(page);
  await english(page).fill('draft');
  await suggest(page).click();
  await expect(settings(page)).toBeVisible();
  expect(requested).toEqual([]);

  const input = settings(page).getByLabel('Translation access code');
  await expect(input).toHaveAttribute('type', 'password');
  await input.fill('mistyped');
  await settings(page).getByRole('button', { name: 'Save' }).click();
  await expect(settings(page).getByRole('alert')).toContainText('Enter the 64-character');
  await input.fill(access);
  await settings(page).getByRole('button', { name: 'Save' }).click();
  await expect(settings(page)).toHaveCount(0);
  await expect(page.locator('#translator-access')).toHaveValue('');
  await expect(english(page)).toHaveValue('draft');

  await suggest(page).click();
  await expect(page.getByRole('alert')).toContainText('Translation access was rejected');
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(input).toHaveValue('');
  await input.fill(replacement);
  await settings(page).getByRole('button', { name: 'Save' }).click();
  await suggest(page).click();
  await expect(choices(page)).toContainText('чернетка');
  expect(requested).toEqual(['Bearer ' + access, 'Bearer ' + replacement]);
});

test('ignores a stale result and clears suggestions on manual editing', async ({ page }) => {
  let releaseOld = () => {};
  const oldResponse = new Promise<void>(resolve => { releaseOld = resolve; });
  await mockTranslator(page, async route => {
    const { text } = route.request().postDataJSON();
    if (text === 'book') {
      await oldResponse;
      return reply(route, 200, ['книга']);
    }
    return reply(route, 200, ['сторінка', 'аркуш']);
  });

  await openEditor(page, '/#access=' + access);
  await english(page).fill('book');
  const sent = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/translate'));
  await suggest(page).click();
  await sent;
  await expect(page.getByRole('status').filter({ hasText: 'Finding Ukrainian translations' })).toBeVisible();
  await expect(suggest(page)).toBeDisabled();

  await english(page).fill('page');
  await suggest(page).click();
  await expect(choices(page).getByRole('button')).toHaveText(['сторінка', 'аркуш']);
  releaseOld();
  await expect(choices(page)).not.toContainText('книга');
  await ukrainian(page).fill('сторінка');
  await expect(choices(page)).toHaveCount(0);
});

test('shows service errors and keeps manual entry available', async ({ page }) => {
  let status = 503;
  await mockTranslator(page, route => reply(route, status));
  await openEditor(page, '/#access=' + access);
  await english(page).fill('house');
  await suggest(page).click();
  await expect(page.getByRole('alert')).toContainText('Translation suggestions are unavailable');

  status = 429;
  await suggest(page).click();
  await expect(page.getByRole('alert')).toContainText('The translation limit has been reached');

  status = 200;
  await suggest(page).click();
  await expect(page.getByRole('alert')).toContainText('No translations found');
  await ukrainian(page).fill('будинок');
  await page.getByRole('button', { name: 'Save Word' }).click();
  await expect(page.getByText('будинок')).toBeVisible();
});

test('consumes a same-page access link and cancels the pending translation', async ({ page }) => {
  let releaseOld = () => {};
  const oldResponse = new Promise<void>(resolve => { releaseOld = resolve; });
  const requested: string[] = [];
  await mockTranslator(page, async route => {
    const authorization = route.request().headers().authorization;
    requested.push(authorization);
    if (authorization === 'Bearer ' + access) {
      await oldResponse;
      return reply(route, 200, ['попередній']);
    }
    return reply(route, 200, ['поточний']);
  });

  await openEditor(page, '/#access=' + access);
  await english(page).fill('draft');
  const sent = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/translate'));
  await suggest(page).click();
  await sent;
  await expect(suggest(page)).toBeDisabled();

  await page.evaluate(code => { window.location.hash = 'access=' + code; }, replacement);
  await expect(page).toHaveURL('/');
  await expect(suggest(page)).toBeEnabled();
  await expect(english(page)).toHaveValue('draft');
  await suggest(page).click();
  await expect(choices(page)).toContainText('поточний');
  releaseOld();
  await expect(choices(page)).not.toContainText('попередній');
  expect(requested).toEqual(['Bearer ' + access, 'Bearer ' + replacement]);
});

test('keeps an access code installed in another tab when the old code is rejected', async ({ page, context }) => {
  let releaseRejection = () => {};
  const rejection = new Promise<void>(resolve => { releaseRejection = resolve; });
  await mockTranslator(page, async route => {
    if (route.request().headers().authorization === 'Bearer ' + access) {
      await rejection;
      return reply(route, 401);
    }
    expect(route.request().headers().authorization).toBe('Bearer ' + replacement);
    return reply(route, 200, ['чернетка']);
  });

  await openEditor(page, '/#access=' + access);
  await english(page).fill('draft');
  const sent = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/translate'));
  await suggest(page).click();
  await sent;

  const other = await context.newPage();
  await openEditor(other, '/#access=' + replacement);
  await expect(other).toHaveURL('/');
  releaseRejection();

  await expect(page.getByRole('alert')).toContainText('Translation access changed');
  await suggest(page).click();
  await expect(choices(page)).toContainText('чернетка');

  await mockTranslator(other, route => {
    expect(route.request().headers().authorization).toBe('Bearer ' + replacement);
    return reply(route, 200, ['чернетка']);
  });
  await openEditor(other);
  await english(other).fill('draft');
  await suggest(other).click();
  await expect(choices(other)).toContainText('чернетка');
});
