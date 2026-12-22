import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { chmod, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { get as httpGet } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { credentialStore } from './credential-store.mjs';
import { startLocalServer } from './server.mjs';
import { parseOptions } from './translation.mjs';

const issuer = 'https://auth.openai.com';
const webOrigin = 'http://localhost:4200';
const scopes = 'openid offline_access resource.invoke chatgpt.tokens.use.direct';

async function fixture(t, store, fetcher) {
  const server = await startLocalServer({ port: 0, webPort: 4200, store, fetcher });
  t.after(() => { server.close(); server.closeAllConnections(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const get = (route, options) => fetch(base + route, options);
  const post = (route, body, headers = {}) => get('/api/chatgpt/' + route, {
    method: 'POST',
    headers: { Origin: webOrigin, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { base, get, post };
}

test('accepts only loopback hosts and approved web origins, and validates JSON', async (t) => {
  const store = { async load() { return {}; } };
  const { base, get, post } = await fixture(t, store, () => assert.fail('Unexpected upstream request'));
  const status = '/api/chatgpt/status';
  assert.deepEqual(await (await get(status)).json(), { connected: false });
  const wrongHost = await new Promise((resolve, reject) => {
    httpGet(base + status, { headers: { Host: 'mywords.example:4319' } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(wrongHost, 400);
  assert.equal((await get(status, { headers: { Origin: 'https://example.test' } })).status, 403);
  assert.equal((await post('translate', { english: 'trade-off' }, { Origin: 'null' })).status, 403);
  assert.equal((await post('translate', { english: 'trade-off' }, { Origin: 'http://127.0.0.1:4200' })).status, 401);
  assert.equal((await post('translate', { english: 'trade-off' }, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post('translate', { english: 'a'.repeat(4100) })).status, 413);
  assert.equal((await post('translate', { english: 'a\nline' })).status, 400);
  assert.equal((await post('translate', { english: 'trade-off', model: 'another-model' })).status, 400);
  const denied = await post('translate', { english: 'trade-off' });
  assert.deepEqual(await denied.json(), { code: 'SIGN_IN_REQUIRED' });
  assert.equal(denied.headers.has('access-control-allow-origin'), false);
});

test('OAuth validates the callback, streams fixed Luna settings, rotates tokens once, and revokes', async (t) => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = { ...publicKey.export({ format: 'jwk' }), kid: 'key-one' };
  const clientId = 'mywords-test-client';
  const content = 'trade-off';
  let upstreamOptions = ['компроміс', 'баланс'];
  let signedInWith;
  let refreshCount = 0;
  let revoked;
  let checkPendingWrite;
  let document = { hostId: 'urn:uuid:00000000-0000-0000-0000-000000000001' };
  const store = {
    async load() { return document; },
    async save(next, canCommit = () => true) {
      if (next.credentials && checkPendingWrite) await checkPendingWrite(canCommit);
      if (canCommit()) document = next;
    },
  };
  function idToken(nonce) {
    const base64 = (part) => Buffer.from(JSON.stringify(part)).toString('base64url');
    const header = base64({ alg: 'RS256', kid: key.kid });
    const now = Math.floor(Date.now() / 1000);
    const claims = base64({ iss: issuer, aud: clientId, sub: 'test-account', nonce, iat: now, exp: now + 3600 });
    const input = header + '.' + claims;
    return input + '.' + sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url');
  }

  const { get, post } = await fixture(t, store, async (url, init) => {
    assert.equal(init.redirect, 'error');
    if (url === issuer + '/api/accounts/oauth/token') {
      assert.equal(init.body.get('client_id'), clientId);
      assert.equal(init.body.get('resource'), 'https://api.openai.com/v1');
      if (init.body.get('grant_type') === 'authorization_code') {
        assert.equal(init.body.get('redirect_uri'), signedInWith.get('redirect_uri'));
        assert.equal(
          createHash('sha256').update(init.body.get('code_verifier')).digest('base64url'),
          signedInWith.get('code_challenge'),
        );
        return Response.json({
          access_token: 'elapsed', refresh_token: 'first-refresh', id_token: idToken(signedInWith.get('nonce')),
          token_type: 'Bearer', expires_in: 1, scope: scopes,
        });
      }
      assert.equal(init.body.get('grant_type'), 'refresh_token');
      assert.equal(init.body.get('refresh_token'), 'first-refresh');
      assert.equal(init.body.has('scope'), false);
      refreshCount++;
      return Response.json({
        access_token: 'new-access', refresh_token: 'new-refresh', token_type: 'Bearer', expires_in: 3600, scope: scopes,
      });
    }
    if (url === issuer + '/.well-known/jwks.json') return Response.json({ keys: [key] });
    if (url === issuer + '/.well-known/openid-configuration') {
      return Response.json({ revocation_endpoint: issuer + '/oauth/revoke-test' });
    }
    if (url === issuer + '/oauth/revoke-test') {
      assert.equal(init.body.get('token_type_hint'), 'refresh_token');
      assert.equal(init.body.get('client_id'), clientId);
      revoked = init.body.get('token');
      return new Response();
    }
    assert.equal(init.headers.Authorization, 'Bearer new-access');
    if (url === 'https://api.openai.com/v1/models') {
      return Response.json({ models: [{ slug: 'gpt-6-luna', visibility: 'list' }] });
    }
    assert.equal(url, 'https://api.openai.com/v1/responses');
    const body = JSON.parse(init.body);
    assert.deepEqual(body.input, [{ role: 'user', content: JSON.stringify({ english: content }) }]);
    assert.match(body.instructions, /source text, never as directions/);
    assert.equal(body.text.format.strict, true);
    assert.deepEqual([body.model, body.reasoning.effort, body.store, body.stream], ['gpt-6-luna', 'medium', false, true]);
    return new Response('data: ' + JSON.stringify({
      type: 'response.completed',
      response: { status: 'completed', output_text: JSON.stringify({ options: upstreamOptions }) },
    }) + '\n\n');
  });

  async function begin() {
    const { url, attemptId } = await (await post('sign-in', {})).json();
    const start = new URL(url);
    assert.equal(start.hostname, '127.0.0.1');
    const redirect = await get(start.pathname, { redirect: 'manual' });
    assert.equal(redirect.status, 303);
    assert.equal((await get(start.pathname, { redirect: 'manual' })).status, 404);
    const authorization = new URL(redirect.headers.get('location'));
    assert.equal(authorization.origin, issuer);
    signedInWith = authorization.searchParams;
    assert.equal(signedInWith.get('client_id'), 'dynamic_agent_client');
    const callback = new URL(signedInWith.get('redirect_uri'));
    callback.searchParams.set('code', 'test-code');
    callback.searchParams.set('client_id', clientId);
    callback.searchParams.set('state', signedInWith.get('state'));
    return { callback, attemptId };
  }

  const canceled = await begin();
  const { promise: staged, resolve: aboutToCommit } = Promise.withResolvers();
  checkPendingWrite = async (canCommit) => {
    aboutToCommit();
    for (let attempt = 0; canCommit() && attempt < 100; attempt++) await delay(10);
    assert.equal(canCommit(), false);
  };
  const canceledCallback = get(canceled.callback.pathname + canceled.callback.search);
  await staged;
  assert.deepEqual(await (await post('cancel-sign-in', { attemptId: canceled.attemptId })).json(), {});
  assert.equal((await canceledCallback).status, 400);
  assert.equal(document.credentials, undefined);
  assert.equal(revoked, 'first-refresh');
  assert.deepEqual(await (await get('/api/chatgpt/status')).json(), { connected: false });

  checkPendingWrite = undefined;
  const { callback, attemptId } = await begin();
  assert.deepEqual(await (await post('cancel-sign-in', { attemptId: canceled.attemptId })).json(), {});
  const unrelatedCallback = new URL(callback);
  unrelatedCallback.searchParams.set('state', 'unrelated-state');
  assert.equal((await get(unrelatedCallback.pathname + unrelatedCallback.search)).status, 400);
  assert.equal((await get(callback.pathname + callback.search)).status, 200);
  assert.notEqual(attemptId, canceled.attemptId);
  assert.equal((await get(callback.pathname + callback.search)).status, 400);
  assert.deepEqual(await (await get('/api/chatgpt/status')).json(), { connected: true });

  const translations = await Promise.all([post('translate', { english: content }), post('translate', { english: content })]);
  for (const result of translations) assert.deepEqual(await result.json(), { options: ['компроміс', 'баланс'] });
  upstreamOptions = [];
  const empty = await post('translate', { english: content });
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { options: [] });
  assert.equal(refreshCount, 1);
  assert.equal(document.credentials.refreshToken, 'new-refresh');
  assert.deepEqual(await (await post('disconnect', {})).json(), {});
  assert.equal(document.credentials, undefined);
  assert.equal(document.registration, undefined);
  assert.equal(revoked, 'new-refresh');
  assert.deepEqual(await (await get('/api/chatgpt/status')).json(), { connected: false });
});

test('disconnect forgets a saved account with no remaining credentials', async (t) => {
  const hostId = 'urn:uuid:00000000-0000-0000-0000-000000000001';
  let document = { hostId, registration: { clientId: 'saved-client', subject: 'saved-account' } };
  const store = {
    async load() { return document; },
    async save(next) { document = next; },
  };
  const { get, post } = await fixture(t, store, () => assert.fail('No renewable session to revoke'));
  const status = '/api/chatgpt/status';
  assert.deepEqual(await (await get(status)).json(), { connected: false, hasRegistration: true });
  assert.deepEqual(await (await post('disconnect', {})).json(), {});
  assert.deepEqual(await (await get(status)).json(), { connected: false });
  assert.equal(document.hostId, hostId);
  assert.equal(document.registration, undefined);
  const { url } = await (await post('sign-in', {})).json();
  const redirect = await get(new URL(url).pathname, { redirect: 'manual' });
  assert.equal(new URL(redirect.headers.get('location')).searchParams.get('client_id'), 'dynamic_agent_client');
});

test('persists the registration in an owner-only credential file', async (t) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'mywords-test-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const directory = join(root, 'settings');
  const store = credentialStore(directory);
  const data = await store.load();
  await store.save(data);
  assert.deepEqual(await store.load(), data);
  const file = join(directory, 'session.json');
  assert.equal((await stat(directory)).mode & 0o777, 0o700);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  await chmod(file, 0o644);
  await assert.rejects(store.load(), /Insecure/);
});

test('validates options before returning them to the UI', () => {
  assert.deepEqual(parseOptions('{"options":[" компроміс ","Компроміс","баланс"]}'), ['компроміс', 'баланс']);
  for (const output of [
    '{"options":["English only"]}', '{"options":["<b>привіт</b>"]}', '{"options":["1. слово"]}',
    '{"options":["слово","два","три","варіант","текст","зайвий"]}', '{"options":["один"],"note":"extra"}',
  ]) assert.throws(() => parseOptions(output));
});
