import { expect, test, type Page } from '@playwright/test';

async function enterWord(page: Page, english: string, ukrainian: string) {
  await page.getByLabel('English', { exact: true }).fill(english);
  await page.getByLabel('Ukrainian', { exact: true }).fill(ukrainian);
}

async function addWord(page: Page, english: string, ukrainian: string) {
  await page.getByRole('button', { name: 'Add Word', exact: true }).click();
  await enterWord(page, english, ukrainian);
  await page.getByRole('button', { name: 'Save Word' }).click();
  await expect(page.getByRole('heading', { name: 'Dictionary' })).toBeVisible();
}

test('creates, searches, edits, and deletes words', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'No cards yet' })).toBeVisible();
  await page.getByRole('button', { name: 'Dictionary' }).click();
  await expect(page.getByRole('heading', { name: 'No words yet' })).toBeVisible();
  await expect(page.getByRole('searchbox')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add First Word' }).click();
  await expect(page.getByRole('button', { name: 'Save Word' })).toBeDisabled();
  await enterWord(page, '   ', 'нюанс');
  await expect(page.getByRole('button', { name: 'Save Word' })).toBeDisabled();
  await enterWord(page, ' nuance ', ' нюанс ');
  await page.getByRole('button', { name: 'Save Word' }).click();
  await expect(page.getByText('Word saved')).toBeVisible();
  await expect(page.getByText('1 word', { exact: true })).toBeVisible();

  await addWord(page, 'Book', 'книга');
  await expect(page.getByRole('listitem').first()).toContainText('Book');
  await page.getByRole('searchbox').fill('НЮАНС');
  await expect(page.getByText('1 result')).toBeVisible();
  await expect(page.getByRole('listitem')).toHaveCount(1);
  await page.getByRole('searchbox').fill('missing');
  await expect(page.getByRole('heading', { name: 'No results' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear Search', exact: true }).last().click();

  await page.getByRole('button', { name: 'Add Word', exact: true }).click();
  await enterWord(page, 'NUANCE', 'відтінок');
  await page.getByRole('button', { name: 'Save Word' }).click();
  await expect(page.getByText('This word is already in Dictionary.')).toBeVisible();
  await expect(page.getByText('нюанс')).toBeVisible();
  await page.getByRole('button', { name: 'Edit Existing Word' }).click();
  await expect(page.getByLabel('Ukrainian', { exact: true })).toHaveValue('нюанс');
  await enterWord(page, 'nuance', 'відтінок');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText('відтінок')).toBeVisible();

  await page.getByRole('button', { name: 'Edit nuance' }).click();
  await page.getByRole('button', { name: 'Delete Word' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('“nuance” will be removed from Dictionary.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Word' })).toBeVisible();
  await page.getByRole('button', { name: 'Delete Word' }).click();
  await dialog.getByRole('button', { name: 'Delete Word' }).click();
  await expect(page.getByText('1 word', { exact: true })).toBeVisible();
  await expect(page.getByText('nuance')).toHaveCount(0);
});

test('restores unanswered practice and repeats Again once', async ({ page }) => {
  await page.goto('/');
  await addWord(page, 'nuance', 'нюанс');
  await addWord(page, 'Book', 'книга');
  await page.getByRole('button', { name: 'Practice' }).click();
  await expect(page.getByText('Card 1 of 2')).toBeVisible();
  await expect(page.getByText('нюанс')).toHaveCount(0);
  await page.getByRole('button', { name: 'Show Translation' }).click();
  await expect(page.getByText('нюанс')).toBeVisible();
  await page.getByRole('button', { name: 'Again' }).click();
  await expect(page.getByText('Book', { exact: true })).toBeVisible();
  await expect(page.getByText('Card 1 of 2')).toBeVisible();
  await page.getByRole('button', { name: 'Show Translation' }).click();

  await page.reload();
  await expect(page.getByText('Book', { exact: true })).toBeVisible();
  await expect(page.getByText('книга')).toHaveCount(0);
  await page.getByRole('button', { name: 'Show Translation' }).click();
  await page.getByRole('button', { name: 'Got It' }).click();
  await expect(page.getByText('Card 2 of 2')).toBeVisible();
  await page.getByRole('button', { name: 'Show Translation' }).click();
  await page.getByRole('button', { name: 'Again' }).click();
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
  await page.getByRole('button', { name: 'Review Again' }).click();
  await expect(page.getByText('Card 1 of 2')).toBeVisible();
});

test('edits and deletes cards during practice', async ({ page }) => {
  await page.goto('/');
  await addWord(page, 'nuance', 'нюанс');
  await addWord(page, 'Book', 'книга');
  await page.getByRole('button', { name: 'Edit nuance' }).click();
  await enterWord(page, 'shade', 'відтінок');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await page.getByRole('button', { name: 'Practice' }).click();
  await expect(page.getByText('shade')).toBeVisible();
  await page.getByRole('button', { name: 'Show Translation' }).click();
  await expect(page.getByText('відтінок')).toBeVisible();
  await page.getByRole('button', { name: 'Dictionary' }).click();
  await page.getByRole('button', { name: 'Edit shade' }).click();
  await page.getByRole('button', { name: 'Delete Word' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete Word' }).click();
  await page.getByRole('button', { name: 'Practice' }).click();
  await expect(page.getByText('Card 1 of 1')).toBeVisible();
  await expect(page.getByText('Book', { exact: true })).toBeVisible();
  await expect(page.getByText('книга')).toHaveCount(0);
});

test('a stale practice view cannot grade a word changed in another tab', async ({ page, context }) => {
  await page.goto('/');
  await addWord(page, 'nuance', 'нюанс');
  await page.getByRole('button', { name: 'Practice' }).click();
  await page.getByRole('button', { name: 'Show Translation' }).click();

  const second = await context.newPage();
  await second.goto('/');
  await second.getByRole('button', { name: 'Dictionary' }).click();
  await second.getByRole('button', { name: 'Edit nuance' }).click();
  await enterWord(second, 'shade', 'відтінок');
  await second.getByRole('button', { name: 'Save Changes' }).click();
  await expect(second.getByText('shade')).toBeVisible();

  await page.getByRole('button', { name: 'Got It' }).click();
  await expect(page.getByText('shade')).toBeVisible();
  await expect(page.getByText('відтінок')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Show Translation' })).toBeVisible();
});

test('a stale editor cannot overwrite or delete another tab’s changes', async ({ page, context }) => {
  await page.goto('/');
  await addWord(page, 'nuance', 'нюанс');
  await page.getByRole('button', { name: 'Edit nuance' }).click();

  const second = await context.newPage();
  await second.goto('/');
  await second.getByRole('button', { name: 'Dictionary' }).click();
  await second.getByRole('button', { name: 'Edit nuance' }).click();
  await enterWord(second, 'shade', 'відтінок');
  await second.getByRole('button', { name: 'Save Changes' }).click();
  await expect(second.getByText('shade')).toBeVisible();

  await enterWord(page, 'nuance', 'тонкість');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByRole('alert')).toContainText('This word changed.');
  await page.getByRole('button', { name: 'Delete Word' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete Word' }).click();
  await expect(page.getByRole('alert')).toContainText('This word changed.');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('shade')).toBeVisible();
});

test('Review Again preserves newly scheduled practice from another tab', async ({ page, context }) => {
  await page.goto('/');
  await addWord(page, 'nuance', 'нюанс');
  await page.getByRole('button', { name: 'Practice' }).click();
  await page.getByRole('button', { name: 'Show Translation' }).click();
  await page.getByRole('button', { name: 'Got It' }).click();
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();

  const second = await context.newPage();
  await second.goto('/');
  await addWord(second, 'Book', 'книга');

  await page.getByRole('button', { name: 'Review Again' }).dispatchEvent('click');
  await expect(page.getByText('Book', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Show Translation' }).click();
  await page.getByRole('button', { name: 'Got It' }).click();
  await expect(page.getByRole('heading', { name: 'All caught up' })).toBeVisible();
});

test('restores a private backup into an empty dictionary and keeps progress', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Dictionary' }).click();
  await page.getByRole('button', { name: 'Settings' }).click();
  const field = page.getByLabel('Backup text');
  const restore = page.getByRole('button', { name: 'Restore backup' });
  await field.fill('invalid');
  await restore.click();
  await expect(page.getByText(/Paste a valid MyWords/)).toBeVisible();
  const data = { mywords: 1, words: [{ id: 'a', english: 'hello', ukrainian: 'привіт',
    level: 2, createdAt: 1000, dueAt: Date.now() + 86400000 }], session: null };
  await field.fill(JSON.stringify(data));
  await restore.click();
  await expect(page.getByText('Backup restored.')).toBeVisible();
  await expect(restore).toHaveCount(0);
  expect(JSON.parse(await field.inputValue())).toEqual(data);
  await page.reload();
  await page.getByRole('button', { name: 'Dictionary' }).click();
  await expect(page.getByText('привіт')).toBeVisible();
});
