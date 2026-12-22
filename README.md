# MyWords

MyWords is a local English–Ukrainian flashcard app. Add translations in Dictionary, then practice by revealing each answer and choosing Again or Got It. Search matches either language.

## Web development

Use Node.js 22.12 or newer in the Node 22 series. From the repository root:

```sh
nvm use
npm ci
npm start
```

Open [MyWords on localhost](http://localhost:4200). Run `npm run build` to produce the static app in `apps/mobile/dist/browser`.

## Checks

```sh
npm test
npx playwright install chromium webkit
npm run test:e2e
```

Vitest covers the review rules and IndexedDB transactions. Playwright exercises the editor, Dictionary, Practice, and reload behavior in Chromium and WebKit.

## Review and storage

Practice shows overdue cards first, then new words in the order they were added. Got It schedules the next review in 1, 3, 7, 14, or 30 days. Again sends the card to the end of the current queue and defers the card for ten minutes if rated Again a second time. Review Again starts a manual round without changing scheduled review times.

The app stores the dictionary, review progress, and unfinished queue in IndexedDB. Reloading restores the current card with its translation hidden. Data stays local to the browser profile or app installation. Clearing that storage removes the saved dictionary and review progress.

`packages/core` contains the TypeScript dictionary and review rules. `apps/mobile` contains the Angular and Ionic UI and IndexedDB adapter.
