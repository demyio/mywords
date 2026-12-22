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

## iOS

Use Xcode with an installed iOS Simulator runtime. The app targets iOS 16.0 and later to stay within the Angular 20 Safari baseline. The dictionary and review queue are stored on the device, and the app bundles its interface and fonts for offline use. [Angular 20 browser support](https://v20.angular.dev/reference/versions#browser-support)

From the repository root, sync the web build and open the native project:

```sh
npm run ios:sync
open apps/mobile/ios/App/App.xcodeproj
```

Choose the App scheme and an iOS simulator in Xcode, then run the app. For a command-line simulator build:

```sh
xcodebuild -project apps/mobile/ios/App/App.xcodeproj -scheme App \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

Run `npm run ios:sync` again after changing the web app. Xcode resolves Capacitor through Swift Package Manager.
