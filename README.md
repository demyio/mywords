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

## Microsoft Translator

MyWords can translate English into Ukrainian through a Cloudflare Worker backed by Microsoft Translator. In the word editor, enter the English text and select **Suggest translations** next to the Ukrainian field. Choose a suggestion or enter your own translation before saving the card. The Worker accepts up to 200 characters per request and allows 100 requests per day across all users. The quota resets at midnight UTC. Translation requires an internet connection. Manual entry and practice work offline.

Open a privately shared MyWords URL ending in `#access=YOUR_ACCESS_CODE`, or open **Translation Settings** using the gear in the word editor and paste the code. Use the gear to enter the code directly in the installed web app or native iOS app.

### Deploy the translation Worker

Create a Microsoft Translator resource in the Global region. From the repository root, run the following commands. Enter the Microsoft API key for `TRANSLATOR_KEY` and a separate 64-character hexadecimal access code for `ACCESS_TOKEN`. Generate a code with `openssl rand -hex 32`. [Cloudflare Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

```sh
npx wrangler deploy --config apps/translator/wrangler.jsonc
npx wrangler secret put TRANSLATOR_KEY --config apps/translator/wrangler.jsonc
npx wrangler secret put ACCESS_TOKEN --config apps/translator/wrangler.jsonc
```

Set the deployed Worker URL, including `/translate`, in `apps/mobile/src/app/translator-url.ts` before building the app. If the app uses a different hosting origin, update the allowed origins in `apps/translator/worker.mjs` before deploying the Worker. Keep the translation access code private. Anyone with it can read or dismiss queued selections. If you previously shared it, rotate it before enabling Quick Add.

## Checks

```sh
npm test
npx playwright install chromium webkit
npm run test:e2e
```

Vitest covers the review rules and IndexedDB transactions. Node tests cover the translation Worker with mocked Microsoft Translator responses. Playwright exercises the editor, Dictionary, Practice, and reload behavior in Chromium and WebKit.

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

Choose the App scheme and an iOS simulator in Xcode, then run the app. To build for the simulator from the command line, run the following command.

```sh
xcodebuild -project apps/mobile/ios/App/App.xcodeproj -scheme App \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

Run `npm run ios:sync` again after changing the web app. Xcode resolves Capacitor through Swift Package Manager.

## Installable web app

Run `npm run build:pwa` and serve the contents of `apps/mobile/dist-pwa/browser` over HTTPS at `/mywords/`. Use a trusted origin. All apps on the same origin can access its IndexedDB. Deploy only the static output. Never upload personal data or sign-in files.

On iPhone, open the deployed URL in Safari, choose Share → Add to Home Screen, then open MyWords from its icon while online. Let the first load finish. Practice, Dictionary and manual entry work offline after the service worker has cached the build. Close all MyWords windows and reopen to activate a downloaded update.

The installed web app stores words and progress locally, separately from Capacitor. Clearing site data deletes them.

After building, run `npx playwright test -c pwa-tests/playwright.config.ts` to verify offline reloads.

## Upgrading from the earlier ChatGPT build

If you connected ChatGPT in an earlier build, disconnect it in that build before upgrading or revoke MyWords in [ChatGPT settings](https://chatgpt.com/settings). Switching translators does not revoke previous grants. This version does not access older credentials in the local server’s session file or the iOS Keychain.

## Quick Add on iPhone

For copied text, open MyWords and tap **Paste**. If iOS asks for clipboard access, choose **Allow Paste**. You can always paste directly into English. MyWords never checks your clipboard in the background. With translation access and internet connectivity, Quick Add requests suggestions automatically for new entries. Only paste text you want to send to Microsoft. Review the translation and tap **Save Word** to save.

For selected text, choose **Share → Add to MyWords** in an app that shares plain text. Open the existing MyWords Home Screen icon within ten minutes. Set up translation access in that installed app first. A regular Safari tab uses separate storage. Quick Add does not open a new tab or save a card automatically.

The shortcut sends the selection to the private Worker. The queue holds up to ten distinct entries of up to 200 characters each. They expire after ten minutes and are removed on acknowledgement. The shortcut has a separate write-only credential. Keep the signed file private. Microsoft receives the English text when MyWords asks for translation suggestions.

### Create a personal shortcut

Generate a unique 32-byte hexadecimal secret for this installation and set the Worker secret `QUICK_ADD_TOKEN` to the same value. Never reuse either Translator credential. On a Mac signed in to iCloud, run the following from the repository root with a private file containing the new secret.

```sh
umask 077
work=$(mktemp -d)
python3 tools/quick-add.py "$work/input.shortcut" < "$HOME/.config/mywords/quick-add-token.txt"
shortcuts sign --mode people-who-know-me -i "$work/input.shortcut" -o "$work/Add to MyWords.shortcut"
open "$work/Add to MyWords.shortcut"
```

Confirm **Add Shortcut** and sync Shortcuts with the iPhone via iCloud. If you change the Worker hostname, update it in the shortcut generator and the mobile configuration. Rotating the write-only secret invalidates older shortcuts.
