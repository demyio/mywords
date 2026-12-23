import { expect, test, type Page, type Route } from '@playwright/test';

const access = 'a'.repeat(64);
const english = (page: Page) => page.getByLabel('English', { exact: true });
const ukrainian = (page: Page) => page.getByLabel('Ukrainian', { exact: true });
const paste = (page: Page) => page.getByRole('button', { name: 'Paste', exact: true });
const save = (page: Page) => page.getByRole('button', { name: 'Save Word' });
const cors = { 'access-control-allow-origin': '*' };

async function mockClipboard(page: Page, text: string | null) {
  await page.addInitScript(value => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        readText: async () => {
          if (value === null) throw new DOMException('Denied', 'NotAllowedError');
          return value;
        },
      },
    });
  }, text);
}

async function mockWorker(page: Page, path: string, handler: (route: Route) => Promise<void>) {
  await page.route(url => url.pathname === path, async route => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({
        status: 204,
        headers: {
          ...cors,
          'access-control-allow-methods': 'GET, DELETE, POST',
          'access-control-allow-headers': 'authorization, content-type',
        },
      });
      return;
    }
    expect(route.request().headers().authorization).toBe('Bearer ' + access);
    await handler(route);
  });
}

async function mockStandalone(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true });
  });
}

async function resume(page: Page) {
  await page.evaluate(() => {
    for (const state of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }
    window.dispatchEvent(new Event('pageshow'));
  });
}

test('pastes from Practice, requests suggestions, and leaves Save to the user', async ({ page }) => {
  await mockClipboard(page, '  “C++!”\n');
  await mockWorker(page, '/translate', route => {
    expect(route.request().postDataJSON()).toEqual({ text: 'C++' });
    return route.fulfill({ headers: cors, json: { options: ['Сі-плюс-плюс'] } });
  });

  await page.goto('/#access=' + access);
  await paste(page).click();
  await expect(english(page)).toHaveValue('C++');
  await expect(ukrainian(page)).toHaveValue('');
  await expect(save(page)).toBeDisabled();
  await page.getByRole('button', { name: 'Сі-плюс-плюс' }).click();
  await expect(save(page)).toBeEnabled();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Dictionary', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No words yet' })).toBeVisible();
});

test('pastes from Dictionary and matches an existing spelling via englishKey', async ({ page }) => {
  await mockClipboard(page, '  ( DON’T   PANIC! ) ');
  await page.goto('/');
  await page.getByRole('button', { name: 'Add Word', exact: true }).click();
  await english(page).fill('Don’t panic');
  await ukrainian(page).fill('Не панікуй');
  await save(page).click();

  await paste(page).click();
  await expect(english(page)).toHaveValue('DON’T PANIC');
  await expect(page.getByText('This word is already in Dictionary.')).toBeVisible();
  await expect(save(page)).toBeDisabled();
  await page.getByRole('button', { name: 'Edit Existing Word' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Word' })).toBeVisible();
  await expect(ukrainian(page)).toHaveValue('Не панікуй');
});

test('supports native paste after denial and rejects overlong clipboard text', async ({ page }) => {
  await mockClipboard(page, null);
  await page.goto('/');
  await paste(page).click();
  await expect(page.getByText('Touch and hold the English field, then choose Paste.')).toBeVisible();

  const nativePaste = (text: string) => english(page).evaluate((input, payload) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', payload);
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, text);
  await nativePaste('x'.repeat(201));
  await expect(page.getByText('Copy a word or phrase of 200 characters or fewer.')).toBeVisible();
  await expect(english(page)).toHaveValue('');
  const phrase = "'tis " + '😀'.repeat(195);
  await nativePaste(phrase);
  await expect(english(page)).toHaveValue(phrase);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Suggest translations' })).toBeEnabled();
});

test('does not translate quick paste while offline', async ({ page }) => {
  await mockClipboard(page, ' ( page! ) ');
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'onLine', { value: false });
  });
  let requests = 0;
  await mockWorker(page, '/translate', route => {
    requests += 1;
    return route.fulfill({ headers: cors, json: { options: ['сторінка'] } });
  });
  await page.goto('/#access=' + access);
  await paste(page).click();
  await expect(english(page)).toHaveValue('page');
  await expect(ukrainian(page)).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Suggest translations' })).toBeEnabled();
  expect(requests).toBe(0);
});

test('checks once per installed-app launch and resume and acknowledges the filled item', async ({ page }) => {
  await mockStandalone(page);
  const requests: string[] = [];
  let pending = false;
  await mockWorker(page, '/quick-add', route => {
    const method = route.request().method();
    requests.push(method);
    if (method === 'DELETE') {
      expect(new URL(route.request().url()).searchParams.get('id')).toBe('shared+1');
      return route.fulfill({ status: 204, headers: cors });
    }
    expect(method).toBe('GET');
    return pending
      ? route.fulfill({ headers: cors, json: { id: 'shared+1', text: ' ‘don’t panic!’ ' } })
      : route.fulfill({ status: 204, headers: cors });
  });
  await mockWorker(page, '/translate', route => {
    expect(route.request().postDataJSON()).toEqual({ text: 'don’t panic' });
    return route.fulfill({ headers: cors, json: { options: ['Не панікуй'] } });
  });

  await page.goto('/#access=' + access);
  await expect.poll(() => requests).toEqual(['GET']);
  pending = true;
  await resume(page);
  await expect(english(page)).toHaveValue('don’t panic');
  await expect(ukrainian(page)).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Не панікуй' })).toBeVisible();
  await expect.poll(() => requests).toEqual(['GET', 'GET', 'DELETE']);
  await expect(save(page)).toBeDisabled();
});

test('leaves a share pending when the editor already has a draft', async ({ page }) => {
  await mockStandalone(page);
  let getCount = 0;
  let deletes = 0;
  await mockWorker(page, '/quick-add', route => {
    if (route.request().method() === 'DELETE') {
      deletes += 1;
      return route.fulfill({ status: 204, headers: cors });
    }
    getCount += 1;
    return getCount === 1
      ? route.fulfill({ status: 204, headers: cors })
      : route.fulfill({ headers: cors, json: { id: 'shared', text: 'share me' } });
  });
  await mockWorker(page, '/translate', route =>
    route.fulfill({ headers: cors, json: { options: ['поділитися'] } }));

  await page.goto('/#access=' + access);
  await expect.poll(() => getCount).toBe(1);
  await page.getByRole('button', { name: 'Add Word', exact: true }).click();
  await english(page).fill('my draft');
  await ukrainian(page).fill('чернетка');
  const response = page.waitForResponse(reply => reply.url().endsWith('/quick-add') && reply.status() === 200);
  await resume(page);
  await response;
  await expect(english(page)).toHaveValue('my draft');
  await expect(ukrainian(page)).toHaveValue('чернетка');
  expect(deletes).toBe(0);

  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(english(page)).toHaveValue('share me');
  await expect.poll(() => deletes).toBe(1);
});

test('skips an invalid queued item and opens the next share after saving', async ({ page }) => {
  await mockStandalone(page);
  const queue = [
    { id: 'invalid', text: '…?!' },
    { id: 'first', text: 'first share' },
    { id: 'second', text: 'second share' },
  ];
  const acknowledged: (string | null)[] = [];
  await mockWorker(page, '/quick-add', route => {
    if (route.request().method() === 'DELETE') {
      const id = new URL(route.request().url()).searchParams.get('id');
      expect(id).toBe(queue.shift()?.id);
      acknowledged.push(id);
      return route.fulfill({ status: 204, headers: cors });
    }
    return queue.length
      ? route.fulfill({ headers: cors, json: queue[0] })
      : route.fulfill({ status: 204, headers: cors });
  });
  await mockWorker(page, '/translate', route =>
    route.fulfill({ headers: cors, json: { options: ['слово'] } }));

  await page.goto('/#access=' + access);
  await expect(english(page)).toHaveValue('first share');
  await expect.poll(() => acknowledged).toEqual(['invalid', 'first']);
  await page.getByRole('button', { name: 'слово' }).click();
  await save(page).click();
  await expect(english(page)).toHaveValue('second share');
  await expect.poll(() => acknowledged).toEqual(['invalid', 'first', 'second']);
  await expect(ukrainian(page)).toHaveValue('');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: 'Edit first share' })).toBeVisible();
});
