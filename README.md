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

## ChatGPT translation suggestions

Run `npm start` to start the Angular app and its local ChatGPT service. Use the suggestion control in the word editor and follow **Continue with ChatGPT** to approve plan access. For each request, the service sends the current English entry to OpenAI and asks GPT-6 Luna for up to five Ukrainian translations at medium reasoning. Suggestions only enter your dictionary when you save the card. Existing manual entry and practice work offline.

The web service listens on `127.0.0.1:4319`. The Angular dev proxy forwards same-origin requests from either `http://localhost:4200` or `http://127.0.0.1:4200`. To run a second instance, set both ports, for example `PORT=4201 MYWORDS_CHATGPT_PORT=4320 npm start`. A custom service port uses a separate ChatGPT connection. The static build contains the offline web app. The local service is intended for use on your own machine.

The web service stores your connection in `~/.config/mywords-chatgpt/session.json` in an owner-only directory with an owner-only file. Suggestions use your ChatGPT plan and require Luna to be available for that account. Open **Settings** using the gear in **Dictionary** to disconnect ChatGPT and clear the saved account. If your session has expired, choose **Forget ChatGPT account**. Request suggestions again in the word editor to sign in with a different account. If MyWords cannot confirm revocation, use [ChatGPT Settings](https://chatgpt.com/settings) to disconnect the app. Review app usage in [ChatGPT Usage](https://chatgpt.com/settings/usage).

See OpenAI’s [Sign in with ChatGPT guide](https://developers.openai.com/siwc/token-sharing-open-source/sign-in), [session guide](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions), and [inference guide](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference).

## Checks

```sh
npm test
npx playwright install chromium webkit
npm run test:e2e
```

Vitest covers the review rules and IndexedDB transactions. Node tests cover the local ChatGPT request, sign-in, refresh, and disconnect flows with mocked OpenAI responses. Playwright exercises the editor, ChatGPT Settings, Dictionary, Practice, and reload behavior in Chromium and WebKit.

## Review and storage

Practice shows overdue cards first, then new words in the order they were added. Got It schedules the next review in 1, 3, 7, 14, or 30 days. Again sends the card to the end of the current queue and defers the card for ten minutes if rated Again a second time. Review Again starts a manual round without changing scheduled review times.

The app stores the dictionary, review progress, and unfinished queue in IndexedDB. Reloading restores the current card with its translation hidden. Data stays local to the browser profile or app installation. Clearing that storage removes the saved dictionary and review progress.

`packages/core` contains the TypeScript dictionary and review rules. `apps/mobile` contains the Angular and Ionic UI and IndexedDB adapter.

## iOS

Use Xcode with an installed iOS Simulator runtime. The app targets iOS 16.0 and later to stay within the Angular 20 Safari baseline. The dictionary and review queue are stored on the device, and the app bundles its interface and fonts for offline use. [Angular 20 browser support](https://v20.angular.dev/reference/versions#browser-support)

On iPhone, translation suggestions use the app’s own ChatGPT connection. MyWords opens a Safari sign-in sheet and saves the approved connection in the iOS Keychain. The iPhone app can request suggestions independently of the web app and its local Node service.

From the repository root, sync the web build and open the native project:

```sh
npm run ios:sync
open apps/mobile/ios/App/App.xcodeproj
```

Choose the App scheme and an iOS simulator in Xcode, then run the app with Xcode’s default signing so the app can use the Keychain. For a build-only check without signing:

```sh
xcodebuild -project apps/mobile/ios/App/App.xcodeproj -scheme App \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

Run `npm run ios:sync` again after changing the web app. Xcode resolves Capacitor through Swift Package Manager.

## Installable web app

Run `npm run build:pwa` and serve the contents of `apps/mobile/dist-pwa/browser` over HTTPS at `/mywords/`. Use a trusted origin. All apps on the same origin can access its IndexedDB. Deploy only the static output. Never upload backups or sign-in files.

On iPhone, open the deployed URL in Safari, choose Share → Add to Home Screen, then open MyWords from its icon while online. Let the first load finish. Practice, Dictionary and manual entry work offline after the service worker has cached the build. Close all MyWords windows and reopen to activate a downloaded update.

The installed web app has separate storage from Capacitor. Before switching, open Dictionary → Settings → Copy backup in an updated source app. In the installed PWA, open Dictionary → Settings, paste into Backup text and choose Restore backup. Restore requires an empty dictionary. Backups contain plain text words and practice progress. Keep a private copy outside the browser in case site data is deleted. ChatGPT credentials are excluded.

Static hosting has no local OAuth listener. Copy prompt for ChatGPT copies a request for manual use in ChatGPT. Paste the selected answer into Ukrainian. The native and local development builds retain integrated suggestions.

After building, run `npx playwright test -c pwa-tests/playwright.config.ts` to verify offline reloads.
