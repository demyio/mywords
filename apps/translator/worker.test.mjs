import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import worker, { DailyQuota } from './worker.mjs';

const TOKEN = 'mywords-translator-dummy-token-for-test-only';
const KEY = 'dummy-microsoft-key';
const ALLOWED_ORIGINS = [
  'https://demyio.github.io',
  'capacitor://localhost',
  'http://localhost:4200',
  'http://127.0.0.1:4200',
];
const ORIGIN = ALLOWED_ORIGINS[0];

function quotaBinding(t) {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  const sql = {
    exec(query, ...params) {
      const rows = database.prepare(query).all(...params);
      return { toArray: () => rows };
    },
  };

  const quota = new DailyQuota({ storage: { sql } });
  return {
    database,
    binding: {
      idFromName(name) {
        assert.equal(name, 'global');
        return name;
      },
      get() {
        return { fetch: async (url, init) => quota.fetch(new Request(url, init)) };
      },
    },
  };
}

function app(t, provider) {
  const requests = [];
  const { database, binding } = quotaBinding(t);
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url: new URL(url), init });
    return provider(new URL(url));
  });
  const env = { ACCESS_TOKEN: TOKEN, TRANSLATOR_KEY: KEY, DAILY_QUOTA: binding };
  return { database, requests, send: (request) => worker.fetch(request, env) };
}

function lookup(text, options = {}) {
  const headers = {
    Authorization: 'Bearer ' + TOKEN,
    'Content-Type': 'application/json',
    Origin: ORIGIN,
    ...options.headers,
  };
  return new Request('https://worker.test/translate', {
    method: 'POST',
    body: JSON.stringify({ text }),
    ...options,
    headers,
  });
}

function result(translations) {
  return Response.json([{ translations }]);
}

test('uses dictionary senses and removes duplicate or similar inflections', async (t) => {
  const { requests, send } = app(t, () => result([
    { displayTarget: 'швидкого', confidence: 0.80 },
    { displayTarget: 'хуткий', confidence: 0.70 },
    { displayTarget: 'Швидкий', normalizedTarget: 'швидкий', confidence: 0.90 },
    { displayTarget: 'швидкий!', confidence: 0.60 },
    { displayTarget: 'жвавий', confidence: 0.50 },
    { displayTarget: 'стрімкий', confidence: 0.40 },
    { displayTarget: 'прудкий', confidence: 0.30 },
    { displayTarget: 'оперативний', confidence: 0.20 },
  ]));
  const response = await send(lookup('  fast  '));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { options: ['Швидкий', 'хуткий', 'жвавий', 'стрімкий', 'прудкий'] });
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(requests.length, 1);

  const [{ url, init }] = requests;
  assert.equal(url.href, 'https://api.cognitive.microsofttranslator.com/dictionary/lookup?api-version=3.0&from=en&to=uk');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['Ocp-Apim-Subscription-Key'], KEY);
  assert.deepEqual(JSON.parse(init.body), [{ Text: 'fast' }]);
});

test('keeps unrelated dictionary senses after deduplicating noun cases', async (t) => {
  const { send } = app(t, () => result([
    { displayTarget: 'банк' },
    { displayTarget: 'банку' },
    { displayTarget: 'банком' },
    { displayTarget: 'маяком' },
  ]));
  assert.deepEqual(await (await send(lookup('bank'))).json(), { options: ['банк', 'маяком'] });
});

test('returns the base translation first for phrases and falls back for dictionary misses', async (t) => {
  let dictionaryResponse = () => result([
    { displayTarget: 'Доброго ранку!' },
    { displayTarget: 'Добрий ранок' },
  ]);
  const { requests, send } = app(t, (url) => url.pathname === '/dictionary/lookup'
    ? dictionaryResponse() : result([{ text: 'доброго ранку' }]));

  assert.deepEqual(await (await send(lookup('good morning'))).json(), {
    options: ['доброго ранку', 'Добрий ранок'],
  });
  assert.deepEqual(requests.map(({ url }) => url.pathname), ['/dictionary/lookup', '/translate']);

  dictionaryResponse = () => result([]);
  assert.deepEqual(await (await send(lookup('goodmorning'))).json(), { options: ['доброго ранку'] });
  dictionaryResponse = () => new Response(null, { status: 503 });
  assert.deepEqual(await (await send(lookup('goodmorning'))).json(), { options: ['доброго ранку'] });
  assert.equal(requests.length, 6);
});

test('skips dictionary after 100 characters and caps input at 200 characters', async (t) => {
  const { requests, send } = app(t, () => result([{ text: 'переклад' }]));
  await send(lookup('a'.repeat(100)));
  assert.equal(requests[0].url.pathname, '/dictionary/lookup');

  requests.length = 0;
  const allowed = await send(lookup('a'.repeat(200)));
  assert.deepEqual(await allowed.json(), { options: ['переклад'] });
  assert.deepEqual(requests.map(({ url }) => url.pathname), ['/translate']);
  assert.equal((await send(lookup('a'.repeat(201)))).status, 400);
  assert.equal(requests.length, 1);
});

test('handles preflight for only the four origins and validates requests before reserving quota', async (t) => {
  const { database, requests, send } = app(t, () => result([]));
  for (const origin of ALLOWED_ORIGINS) {
    const preflight = await send(lookup(undefined, {
      method: 'OPTIONS',
      body: undefined,
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization, content-type',
      },
    }));
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), origin);
    assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), 'POST');
    assert.equal(preflight.headers.get('Access-Control-Allow-Headers'), 'Authorization, Content-Type');
  }

  const otherOrigin = await send(lookup('word', { headers: { Origin: ORIGIN + '.attacker.test' } }));
  assert.equal(otherOrigin.status, 403);
  assert.equal(otherOrigin.headers.get('Access-Control-Allow-Origin'), null);
  assert.equal((await send(lookup('word', { headers: { Authorization: 'Bearer wrong' } }))).status, 401);
  assert.equal((await send(lookup(null))).status, 400);
  assert.equal((await send(lookup('word', { body: '{' }))).status, 400);
  assert.equal((await send(lookup('word', { body: ' '.repeat(4097) }))).status, 400);
  assert.equal((await send(lookup('word', { headers: { 'Content-Type': 'text/plain' } }))).status, 415);
  assert.equal(requests.length, 0);
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM daily_quota').get().n, 0);
});

test('enforces a global 100-request quota and resets at midnight UTC', async (t) => {
  let now = Date.parse('2026-01-01T23:59:59.100Z');
  t.mock.method(Date, 'now', () => now);
  const { database, requests, send } = app(t, () => result([{ displayTarget: 'слово' }]));

  const responses = await Promise.all(Array.from({ length: 105 }, () => send(lookup('word'))));
  assert.equal(responses.filter(({ status }) => status === 200).length, 100);
  assert.equal(responses.filter(({ status }) => status === 429).length, 5);
  for (const response of responses.filter(({ status }) => status === 429)) {
    assert.equal(response.headers.get('Retry-After'), '1');
  }
  assert.equal(requests.length, 100);
  assert.deepEqual({ ...database.prepare('SELECT day, count FROM daily_quota').get() }, {
    day: Math.floor(now / 86_400_000),
    count: 100,
  });
  now += 900;
  assert.equal((await send(lookup('word'))).status, 200);
  assert.equal(database.prepare('SELECT count FROM daily_quota').get().count, 1);
  assert.equal(requests.length, 101);
});
