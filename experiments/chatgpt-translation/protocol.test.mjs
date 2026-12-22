import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import {
  beginAuthorization, exchangeAuthorization, luna, readTranslation, stateMatches, translate, verifyIdentity,
} from './protocol.mjs';

const issuer = 'https://auth.openai.com';
const redirectUri = 'http://127.0.0.1:12345/auth/callback';
const host = 'urn:uuid:1161f019-caf1-48e0-b6e4-1a36e2546d66';
const clientId = 'oaiapp_test';
const auth = () => beginAuthorization(redirectUri, host);
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' };
const base64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function idToken(nonce, claimsOverrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: issuer, sub: 'test-account', aud: clientId, nonce, iat: now, exp: now + 60, ...claimsOverrides };
  const message = base64({ alg: 'RS256', kid: jwk.kid }) + '.' + base64(claims);
  return message + '.' + sign('RSA-SHA256', Buffer.from(message), privateKey).toString('base64url');
}

test('dynamic authorization supplies PKCE and ties the callback to a unique state', () => {
  const attempt = auth();
  const params = attempt.url.searchParams;
  assert.equal(attempt.url.origin, issuer);
  assert.equal(params.get('client_id'), 'dynamic_agent_client');
  assert.equal(params.get('agent_name_hint'), 'MyWords');
  assert.equal(params.get('ext_agent_host_id'), host);
  assert.equal(params.get('redirect_uri'), redirectUri);
  assert.equal(params.get('nonce'), attempt.nonce);
  assert.equal(params.get('code_challenge'), createHash('sha256').update(attempt.verifier).digest('base64url'));
  assert.equal(params.get('code_challenge_method'), 'S256');
  assert.equal(stateMatches(params, attempt.state), true);
  assert.equal(stateMatches(params, auth().state), false);
  params.append('state', attempt.state);
  assert.equal(stateMatches(params, attempt.state), false);
});

test('ID token validation rejects a wrong audience, issuer, nonce, expiry or signature', () => {
  const options = { clientId, nonce: 'test-nonce' };
  assert.equal(verifyIdentity(idToken(options.nonce), [jwk], options), 'test-account');
  for (const overrides of [{ aud: 'wrong' }, { iss: 'wrong' }, { nonce: 'wrong' }, { exp: 0 }]) {
    assert.throws(() => verifyIdentity(idToken(options.nonce, overrides), [jwk], options), /identity validation/);
  }
  const forged = idToken(options.nonce).replace(/\.[^.]+$/, '.AAAA');
  assert.throws(() => verifyIdentity(forged, [jwk], options), /identity validation/);
});

test('authorization uses the issued client, validates identity and gates plan usage on returned scopes', async () => {
  const attempt = auth();
  const params = new URLSearchParams({ code: 'test-code', client_id: clientId, state: attempt.state });
  const tokens = {
    access_token: 'test-access',
    token_type: 'Bearer',
    id_token: idToken(attempt.nonce),
    scope: 'openid resource.invoke',
  };
  const fetcher = async (url, options) => {
    if (url.endsWith('/jwks.json')) return Response.json({ keys: [jwk] });
    assert.equal(url, issuer + '/api/accounts/oauth/token');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.body.get('client_id'), clientId);
    assert.equal(options.body.get('code'), 'test-code');
    assert.equal(options.body.get('code_verifier'), attempt.verifier);
    assert.equal(options.body.get('redirect_uri'), redirectUri);
    assert.equal(options.body.get('resource'), 'https://api.openai.com/v1');
    return Response.json(tokens);
  };

  assert.equal((await exchangeAuthorization(params, attempt, fetcher)).accessToken, undefined);
  tokens.scope += ' chatgpt.tokens.use.direct';
  assert.deepEqual(await exchangeAuthorization(params, attempt, fetcher), {
    registration: { clientId, subject: 'test-account' }, accessToken: 'test-access',
  });
});

test('authorization declines and registration mismatches stop before exchange', async () => {
  const noRequests = async () => assert.fail('Unexpected network request');
  const attempt = auth();
  await assert.rejects(exchangeAuthorization(new URLSearchParams({ error: 'access_denied' }), attempt, noRequests), /denied/);
  const registration = { clientId, subject: 'test-account' };
  const returning = beginAuthorization(redirectUri, host, registration);
  assert.equal(returning.url.searchParams.get('client_id'), clientId);
  assert.equal(returning.url.searchParams.has('agent_name_hint'), false);
  const mismatched = new URLSearchParams({ code: 'test-code', client_id: 'oaiapp_different' });
  await assert.rejects(exchangeAuthorization(mismatched, returning, noRequests), /issued client ID/);
});

const eventStream = (events) => new Response(
  events.map((event) => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join(''),
  { headers: { 'Content-Type': 'text/event-stream' } },
);

test('translation sends the selected Luna slug with medium reasoning and requires completion', async () => {
  const fetcher = async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer test-access');
    if (url.endsWith('/models')) return Response.json({ models: [{ visibility: 'list', slug: luna }] });
    assert.equal(url, 'https://api.openai.com/v1/responses');
    const body = JSON.parse(options.body);
    assert.equal(body.model, luna);
    assert.deepEqual(body.reasoning, { effort: 'medium' });
    assert.equal(body.store, false);
    assert.equal(body.stream, true);
    assert.match(body.input[0].content, /trade-off/);
    return eventStream([
      { type: 'response.output_text.delta', delta: 'компро' },
      { type: 'response.output_text.delta', delta: 'міс' },
      { type: 'response.completed' },
    ]);
  };

  assert.equal(await translate('test-access', fetcher), 'компроміс');
  await assert.rejects(readTranslation(eventStream([{ type: 'response.output_text.delta', delta: 'partial' }])),
    /before completion/);
  await assert.rejects(readTranslation(eventStream([{ type: 'response.incomplete' }])), /response.incomplete/);
});

test('the catalog blocks an unlisted Luna and never falls back to another model', async () => {
  const fetcher = async (url) => {
    assert.equal(url, 'https://api.openai.com/v1/models');
    return Response.json({ models: [{ visibility: 'hidden', slug: luna }, { visibility: 'list', slug: 'gpt-6-sol' }] });
  };
  await assert.rejects(translate('test-access', fetcher), /Luna .* is unavailable/);
});

test('a valid event stream works with missing or incorrect Content-Type', async () => {
  const event = {
    type: 'response.completed',
    response: {
      status: 'completed',
      model: luna,
      reasoning: { effort: 'medium' },
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'компроміс' }] }],
    },
  };
  const stream = '\uFEFF: preparing\r\nevent: response.completed\r\ndata: ' + JSON.stringify(event) + '\r\n\r\n';
  assert.equal(await readTranslation(new Response(stream, {
    headers: { 'Content-Type': 'application/octet-stream' },
  })), 'компроміс');
  assert.equal(await readTranslation(new Response(Buffer.from(stream))), 'компроміс');
});

test('completed JSON extracts only assistant output text', async () => {
  const body = {
    status: 'completed',
    model: luna,
    reasoning: { effort: 'medium' },
    output: [
      { type: 'reasoning', content: [{ type: 'reasoning_text', text: 'internal' }] },
      { type: 'message', role: 'assistant', content: [
        { type: 'output_text', text: 'компроміс' },
        { type: 'output_text', text: 'баланс між перевагами й недоліками' },
      ] },
    ],
  };
  assert.equal(await readTranslation(Response.json(body)), 'компроміс\nбаланс між перевагами й недоліками');
  assert.equal(await readTranslation(new Response(JSON.stringify({ ...body, output: undefined, output_text: 'компроміс' }), {
    headers: { 'Content-Type': 'text/event-stream' },
  })), 'компроміс');
  await assert.rejects(readTranslation(Response.json({ ...body, status: 'incomplete' })), /without a completed response/);
});

test('successful HTTP envelopes still reject API errors and incompatible model or effort', async () => {
  const error = { code: 'subscription_sharing_unsupported_capability', message: 'never print this' };
  const safeFailure = { status: 'failed', error };
  await assert.rejects(readTranslation(Response.json(safeFailure)), (failure) => {
    assert.match(failure.message, /subscription_sharing_unsupported_capability/);
    assert.doesNotMatch(failure.message, /never print this/);
    return true;
  });
  await assert.rejects(readTranslation(eventStream([{ type: 'response.failed', response: safeFailure }])),
    /response.failed.*subscription_sharing_unsupported_capability/);

  const body = { status: 'completed', model: luna, reasoning: { effort: 'medium' }, output_text: 'компроміс' };
  await assert.rejects(readTranslation(Response.json({ ...body, model: 'gpt-6-sol' })), /model other than GPT-6 Luna/);
  await assert.rejects(readTranslation(eventStream([
    { type: 'response.created', response: { model: luna, reasoning: { effort: 'low' } } },
    { type: 'response.completed', response: body },
  ])), /effort other than medium/);
});

test('an invalid body reports status, MIME and request ID without exposing the body', async () => {
  await assert.rejects(readTranslation(new Response('<html>secret response body</html>', {
    status: 202,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Request-Id': 'req_123abc' },
  })), (error) => {
    assert.match(error.message, /HTTP 202, MIME text\/html, request ID req_123abc/);
    assert.doesNotMatch(error.message, /secret response body/);
    return true;
  });
  await assert.rejects(readTranslation(new Response('{invalid json;', {
    headers: { 'Content-Type': 'application/json', 'X-Request-Id': 'unrecognized header text' },
  })), /HTTP 200, MIME application\/json, request ID unavailable/);
});
