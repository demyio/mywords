# ChatGPT translation prototype

Run from the MyWords repository root with Node.js 22.12 or newer in the Node 22 series.

```sh
node experiments/chatgpt-translation/run.mjs
```

Open the printed loopback address in your browser, select **Continue with ChatGPT**, and complete sign-in and plan consent. The callback automatically fetches your eligible model catalog and requests four Ukrainian translations of “trade-off” using GPT-6 Luna with medium reasoning. The final result appears in the browser and terminal. If your account lacks the required grant or the catalog does not list Luna, the run stops with a diagnostic.

Each run takes one authorization attempt. Stop the listener with Ctrl+C when finished. It also closes after ten minutes. The prototype uses your ChatGPT plan through the Responses API.

The loopback listener binds only to `127.0.0.1`. The prototype verifies the signed OpenAI ID token and checks granted scopes before inference. OAuth tokens stay in memory during the run. The stable host ID and verified client/account mapping are saved with owner-only permissions in `~/.config/mywords-chatgpt-poc`, or in the absolute directory specified by `MYWORDS_CHATGPT_CONFIG_DIR`. Reuse the same directory on subsequent runs to keep the same host ID. Pass `--new` to add another registration or `--client ISSUED_CLIENT_ID` to select a saved one when multiple registrations exist. Manage or revoke an app connection in ChatGPT Settings.

Run tests without credentials or network access.

```sh
node --test experiments/chatgpt-translation/protocol.test.mjs
```

See the [OpenAI Sign in with ChatGPT guide](https://developers.openai.com/siwc/token-sharing-open-source), [model catalog and stream guide](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) and [GPT-6 Luna documentation](https://developers.openai.com/api/docs/models/gpt-6-luna).
