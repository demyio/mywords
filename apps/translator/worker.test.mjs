import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import worker, { DailyQuota } from './worker.mjs';

const TOKEN = 'mywords-translator-dummy-token-for-test-only';
const SHORTCUT_TOKEN = '01'.repeat(32);
const KEY = 'dummy-microsoft-key';
const ALLOWED_ORIGINS = [
  'https://demyio.github.io',
  'capacitor://localhost',
  'http://localhost:4200',
  'http://127.0.0.1:4200',
];
const ORIGIN = ALLOWED_ORIGINS[0];

function quotaBinding(t, objectName = 'global') {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  const sql = {
    exec(query, ...params) {
      const rows = database.prepare(query).all(...params);
      return { toArray: () => rows };
    },
  };

  let alarmAt = null;
  const quota = new DailyQuota({
    storage: { sql, setAlarm: async (time) => { alarmAt = time; } },
  });
  return {
    database,
    alarmAt: () => alarmAt,
    async runAlarm() {
      alarmAt = null;
      await quota.alarm();
    },
    binding: {
      idFromName(name) {
        assert.equal(name, objectName);
        return name;
      },
      get() {
        return { fetch: async (url, init) => quota.fetch(new Request(url, init)) };
      },
    },
  };
}

function quickAddApp(t, overrides = {}) {
  const { binding, ...storage } = quotaBinding(t, 'quick-add');
  const env = { ACCESS_TOKEN: TOKEN, QUICK_ADD_TOKEN: SHORTCUT_TOKEN, DAILY_QUOTA: binding, ...overrides };
  return {
    ...storage,
    send(method, { id, body, headers } = {}) {
      const url = new URL('https://worker.test/quick-add');
      if (id !== undefined) url.searchParams.set('id', id);
      return worker.fetch(new Request(url, {
        method,
        headers: {
          Authorization: 'Bearer ' + (method === 'POST' ? SHORTCUT_TOKEN : TOKEN),
          ...(method !== 'POST' ? { Origin: ORIGIN } : {}),
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        body,
      }), env);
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

test('queues JSON and plain UTF-8 selections in FIFO order until acknowledged', async (t) => {
  const { send } = quickAddApp(t);
  assert.equal((await send('GET')).status, 204);
  const first = await send('POST', { body: JSON.stringify({ text: '  good morning  ' }) });
  assert.equal(first.status, 200);
  assert.equal(await first.text(), 'Open MyWords');
  assert.match(first.headers.get('Content-Type'), /^text\/plain;\s*charset=utf-8$/i);
  assert.equal(first.headers.get('Cache-Control'), 'no-store');
  assert.equal((await send('POST', {
    body: '  добрий день 🦉  ',
    headers: { 'Content-Type': 'text/plain; charset=UTF-8' },
  })).status, 200);

  const peek = await send('GET');
  assert.equal(peek.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.equal(peek.headers.get('Cache-Control'), 'no-store');
  const queued = await peek.json();
  assert.equal(queued.text, 'good morning');
  assert.deepEqual(await (await send('GET')).json(), queued);
  assert.equal((await send('DELETE', { id: queued.id })).status, 204);
  const second = await (await send('GET')).json();
  assert.equal(second.text, 'добрий день 🦉');
  assert.notEqual(second.id, queued.id);
  assert.equal((await send('DELETE', { id: queued.id })).status, 204);
  assert.deepEqual(await (await send('GET')).json(), second);
  assert.equal((await send('DELETE', { id: second.id })).status, 204);
  assert.equal((await send('GET')).status, 204);
});

test('separates shortcut and app credentials and supports authenticated app CORS', async (t) => {
  const { send, database } = quickAddApp(t);
  const unauthenticated = await send('POST', {
    body: '{"text":"word"}', headers: { Authorization: 'Bearer ' + TOKEN },
  });
  assert.equal(unauthenticated.status, 401);
  assert.equal(unauthenticated.headers.get('WWW-Authenticate'), 'Bearer');
  assert.equal(await unauthenticated.text(), 'Unauthorized');
  for (const method of ['GET', 'DELETE']) {
    assert.equal((await send(method, { headers: { Authorization: 'Bearer ' + SHORTCUT_TOKEN } })).status, 401);
    const preflight = await send('OPTIONS', {
      headers: {
        'Access-Control-Request-Method': method,
        'Access-Control-Request-Headers': 'authorization',
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), ORIGIN);
    assert.ok(preflight.headers.get('Access-Control-Allow-Methods').split(', ').includes(method));
  }
  assert.equal((await send('GET', { headers: { Origin: 'https://invalid.test' } })).status, 403);
  assert.equal((await send('DELETE', { id: 'missing' })).status, 400);
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM quick_add').get().n, 0);

  for (const overrides of [{ QUICK_ADD_TOKEN: undefined }, { ACCESS_TOKEN: SHORTCUT_TOKEN }]) {
    const unavailable = await quickAddApp(t, overrides).send('POST', { body: '{"text":"word"}' });
    assert.equal(unavailable.status, 503);
    assert.equal(await unavailable.text(), 'Quick Add unavailable');
  }
  const sharedCredentials = quickAddApp(t, { ACCESS_TOKEN: SHORTCUT_TOKEN });
  assert.equal((await sharedCredentials.send('GET', {
    headers: { Authorization: 'Bearer ' + SHORTCUT_TOKEN },
  })).status, 503);
});

test('rejects unsupported, oversized, or invalid selection bodies', async (t) => {
  const { send } = quickAddApp(t);
  const plain = { 'Content-Type': 'text/plain' };
  assert.equal((await send('POST', { body: 'word', headers: { 'Content-Type': 'text/html' } })).status, 415);
  for (const body of ['{', '{}', '{"text":1}', '{"text":"\\ud800"}']) {
    assert.equal((await send('POST', { body })).status, 400);
  }
  for (const body of ['   ', 'a' + '🦉'.repeat(200), ' '.repeat(4097) + 'word', new Uint8Array([0xff])]) {
    assert.equal((await send('POST', { body, headers: plain })).status, 400);
  }
  const punctuation = await send('POST', { body: '… 🤔 !', headers: plain });
  assert.equal(punctuation.status, 400);
  assert.equal(await punctuation.text(), 'Select text with at least one letter or number');
  assert.equal((await send('GET')).status, 204);
  assert.equal((await send('POST', { body: 'a' + '🦉'.repeat(199), headers: plain })).status, 200);
  assert.equal((await send('POST', { body: '١٢٣', headers: plain })).status, 200);
});

test('caps concurrent submissions and treats a pending duplicate as an idempotent retry', async (t) => {
  const { send, database } = quickAddApp(t);
  const submit = (text) => send('POST', { body: JSON.stringify({ text }) });
  const responses = await Promise.all(Array.from({ length: 12 }, (_, index) => submit('word ' + index)));
  assert.equal(responses.filter(({ status }) => status === 200).length, 10);
  assert.equal(responses.filter(({ status }) => status === 429).length, 2);
  const first = await (await send('GET')).json();
  const duplicate = await submit(' ' + first.text + ' ');
  assert.equal(duplicate.status, 200);
  assert.deepEqual(await (await send('GET')).json(), first);
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM quick_add').get().n, 10);
  await send('DELETE', { id: first.id });
  assert.equal((await submit('new word')).status, 200);
});

test('expires items after ten minutes with or without a foreground request', async (t) => {
  const start = Date.parse('2026-01-01T00:00:00Z');
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const { send, database, alarmAt, runAlarm } = quickAddApp(t);
  const submit = (text) => send('POST', { body: JSON.stringify({ text }) });
  await submit('first');
  assert.equal(alarmAt(), start + 600_000);
  now += 30_000;
  await submit('first');
  await submit('second');
  assert.equal(alarmAt(), start + 600_000);

  now = start + 600_000;
  assert.equal((await (await send('GET')).json()).text, 'second');
  await runAlarm();
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM quick_add').get().n, 1);
  assert.equal(alarmAt(), start + 630_000);
  now = alarmAt();
  await runAlarm();
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM quick_add').get().n, 0);
  assert.equal(alarmAt(), null);
  assert.equal((await send('GET')).status, 204);
});
