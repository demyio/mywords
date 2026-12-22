import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';

const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const dynamicClient = 'dynamic_agent_client';
const requiredScopes = ['openid', 'resource.invoke', 'chatgpt.tokens.use.direct'];
const requestedScopes = ['openid', 'profile', 'email', 'offline_access', ...requiredScopes.slice(1)];
export const luna = 'gpt-6-luna';
const reasoningEffort = 'medium';
export const secret = () => randomBytes(32).toString('base64url');

export class Diagnostic extends Error {
  constructor(message, { code, status } = {}) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
const fail = (message, details) => { throw new Diagnostic(message, details); };

export function beginAuthorization(redirectUri, hostId, registration, { promptConsent = false } = {}) {
  const verifier = secret();
  const state = secret();
  const nonce = secret();
  const url = new URL('/api/accounts/authorize', issuer);
  url.search = new URLSearchParams({
    client_id: registration?.clientId ?? dynamicClient,
    ext_agent_host_id: hostId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: requestedScopes.join(' '),
    resource,
    state,
    nonce,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  if (!registration) url.searchParams.set('agent_name_hint', 'MyWords');
  if (promptConsent) url.searchParams.set('prompt', 'consent');
  return { verifier, state, nonce, redirectUri, registration, url };
}

export function stateMatches(params, state) {
  const values = params.getAll('state');
  if (values.length !== 1) return false;
  const provided = Buffer.from(values[0]);
  const expected = Buffer.from(state);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

function callbackGrant(params, registration) {
  for (const key of ['code', 'iss', 'error', 'client_id']) {
    if (params.getAll(key).length > 1) fail('OpenAI returned an ambiguous authorization response.');
  }
  if (params.has('iss') && params.get('iss') !== issuer) fail('Unexpected authorization issuer.');
  if (params.has('error')) {
    fail(params.get('error') === 'access_denied'
      ? 'ChatGPT plan consent was declined or access was denied.'
      : 'OpenAI returned an authorization error.');
  }
  const issued = params.get('client_id');
  const clientId = registration?.clientId ?? issued;
  const code = params.get('code');
  if (!validClientId(clientId) || (issued !== null && issued !== clientId) || !code) {
    fail('OpenAI did not return a valid code and issued client ID for this attempt.');
  }
  return { clientId, code };
}

export function validClientId(clientId) {
  return typeof clientId === 'string' && /^[A-Za-z0-9_-]{1,250}$/.test(clientId) && clientId !== dynamicClient;
}

function checkTokenResponse(tokens) {
  if (!tokens || typeof tokens.access_token !== 'string' || !/^[A-Za-z0-9_.~+\/-]+=*$/.test(tokens.access_token)
    || tokens.token_type?.toLowerCase?.() !== 'bearer' || typeof tokens.id_token !== 'string') {
    fail('OpenAI returned an incomplete OAuth token response.');
  }
}

export function planGranted(scopes) {
  const granted = new Set(typeof scopes === 'string' ? scopes.split(/\s+/) : []);
  return requiredScopes.every((scope) => granted.has(scope));
}

export function verifyIdentity(token, keys, { clientId, nonce, now = Date.now() / 1000 }) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) throw new Error();
    const [encodedHeader, encodedClaims, signature] = parts;
    const header = JSON.parse(Buffer.from(encodedHeader, 'base64url'));
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || Object.hasOwn(header, 'crit')) throw new Error();
    const matches = keys.filter((key) => key.kid === header.kid && key.kty === 'RSA'
      && (key.alg === undefined || key.alg === 'RS256') && (key.use === undefined || key.use === 'sig'));
    if (matches.length !== 1) throw new Error();
    const key = createPublicKey({ key: matches[0], format: 'jwk' });
    if (!verify('RSA-SHA256', Buffer.from(encodedHeader + '.' + encodedClaims), key, Buffer.from(signature, 'base64url'))) {
      throw new Error();
    }
    const claims = JSON.parse(Buffer.from(encodedClaims, 'base64url'));
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== issuer || audience.length !== 1 || audience[0] !== clientId
      || (claims.azp !== undefined && claims.azp !== clientId)
      || !Number.isFinite(claims.exp) || claims.exp <= now
      || !Number.isFinite(claims.iat) || claims.iat > now + 60
      || (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now))
      || claims.nonce !== nonce || typeof claims.sub !== 'string' || !claims.sub.trim()) {
      throw new Error();
    }
    return claims.sub;
  } catch {
    fail('OpenAI ID token failed signature or identity validation.');
  }
}

const knownErrorCodes = new Set([
  'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated',
  'refresh_token_reused', 'invalid_grant', 'invalid_client', 'model_not_found', 'invalid_request_error', 'server_error', 'rate_limit_exceeded',
  'subscription_sharing_user_not_eligible', 'subscription_sharing_usage_limit_exceeded',
  'subscription_sharing_usage_unavailable', 'subscription_sharing_unsupported_capability',
  'subscription_sharing_route_not_supported', 'subscription_sharing_invalid_user',
  'subscription_sharing_user_unavailable', 'chatpass_v2_scope_not_authorized',
  'chatpass_v2_invalid_authorization_context',
]);

function knownCode(body) {
  const code = body?.error?.code ?? body?.error ?? body?.code;
  return knownErrorCodes.has(code) ? code : undefined;
}

function errorCode(body) {
  const code = knownCode(body);
  return code ? ' (' + code + ')' : '';
}

function responseMetadata(response) {
  const requestId = response.headers.get('x-request-id');
  const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  const id = typeof requestId === 'string' && /^req[-_][a-zA-Z0-9_-]{1,120}$/.test(requestId) ? requestId : 'unavailable';
  const recognizedMime = /^(application|text|binary)\/[a-z0-9][a-z0-9.+_-]{0,60}$/.test(mime ?? '') ? mime : 'unavailable';
  return ' [HTTP ' + response.status + ', MIME ' + recognizedMime + ', request ID ' + id + ']';
}

async function request(url, stage, options = {}, fetcher = fetch) {
  const timeout = stage === 'Responses' ? 120_000 : ['OpenAI discovery', 'OAuth revocation'].includes(stage) ? 5000 : 20_000;
  const response = await fetcher(url, {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
  }).catch(() => fail(stage + ' could not reach OpenAI or timed out.'));
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    fail(stage + ' returned an error' + errorCode(body) + responseMetadata(response) + '.', {
      code: knownCode(body), status: response.status,
    });
  }
  return response;
}

async function readJson(response, stage) {
  return response.json().catch(() => fail(stage + ' returned invalid JSON.'));
}

export async function exchangeAuthorization(params, attempt, fetcher = fetch) {
  const { clientId, code } = callbackGrant(params, attempt.registration);
  const response = await request(issuer + '/api/accounts/oauth/token', 'OAuth token exchange', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: attempt.verifier,
      redirect_uri: attempt.redirectUri,
      resource,
    }),
  }, fetcher);
  const tokens = await readJson(response, 'OAuth token exchange');
  checkTokenResponse(tokens);
  const keysResponse = await request(issuer + '/.well-known/jwks.json', 'OpenAI identity keys', {}, fetcher);
  const { keys } = await readJson(keysResponse, 'OpenAI identity keys');
  const subject = verifyIdentity(tokens.id_token, keys, { clientId, nonce: attempt.nonce });
  if (attempt.registration && subject !== attempt.registration.subject) {
    fail('The signed-in ChatGPT account differs from the selected registration.');
  }
  return {
    registration: { clientId, subject },
    accessToken: planGranted(tokens.scope) ? tokens.access_token : undefined,
    ...(planGranted(tokens.scope) && validRenewableTokens(tokens) ? { credentials: {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      idToken: tokens.id_token,
      scopes: tokens.scope,
      expiresAt: Date.now() + tokens.expires_in * 1000,
    } } : {}),
  };
}

function validRenewableTokens(tokens) {
  return typeof tokens?.access_token === 'string' && /^[A-Za-z0-9_.~+\/-]+=*$/.test(tokens.access_token)
    && tokens.token_type?.toLowerCase?.() === 'bearer'
    && typeof tokens.refresh_token === 'string' && tokens.refresh_token.length > 0
    && Number.isFinite(tokens.expires_in) && tokens.expires_in > 0;
}

export async function refreshAuthorization(session, fetcher = fetch) {
  const response = await request(issuer + '/api/accounts/oauth/token', 'OAuth refresh', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: session.registration.clientId,
      refresh_token: session.credentials.refreshToken,
      resource,
    }),
  }, fetcher);
  const tokens = await readJson(response, 'OAuth refresh');
  if (!validRenewableTokens(tokens)) fail('OpenAI returned an incomplete refresh response.');
  const scopes = tokens.scope ?? session.credentials.scopes;
  if (!planGranted(scopes)) fail('OpenAI no longer grants ChatGPT plan access.', { code: 'plan_grant_removed' });
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    idToken: session.credentials.idToken,
    scopes,
    expiresAt: Date.now() + tokens.expires_in * 1000,
  };
}

export async function revokeAuthorization(session, fetcher = fetch) {
  const metadataResponse = await request(issuer + '/.well-known/openid-configuration', 'OpenAI discovery', {}, fetcher);
  const metadata = await readJson(metadataResponse, 'OpenAI discovery');
  const endpoint = new URL(metadata?.revocation_endpoint);
  if (endpoint.origin !== issuer || endpoint.username || endpoint.password || endpoint.hash) {
    fail('OpenAI returned an unexpected OAuth revocation endpoint.');
  }
  const response = await request(endpoint.href, 'OAuth revocation', {
    method: 'POST',
    body: new URLSearchParams({
      token: session.credentials.refreshToken,
      token_type_hint: 'refresh_token',
      client_id: session.registration.clientId,
    }),
  }, fetcher);
  if (response.status !== 200) fail('OpenAI did not confirm OAuth revocation.');
}

function validateResponseSettings(body, reject) {
  if (body?.model != null && body.model !== luna) reject('Responses reported a model other than GPT-6 Luna');
  if (body?.reasoning?.effort != null && body.reasoning.effort !== reasoningEffort) {
    reject('Responses reported reasoning effort other than medium');
  }
}

function completedText(body, deltas, reject) {
  if (body?.error != null) reject('Responses returned an error' + errorCode(body));
  const messageText = Array.isArray(body?.output)
    ? body.output.filter((item) => item?.type === 'message' && item.role === 'assistant' && Array.isArray(item.content))
      .flatMap((item) => item.content.filter((part) => part?.type === 'output_text' && typeof part.text === 'string'))
      .map((part) => part.text).join('\n')
    : '';
  const output = messageText || (typeof body?.output_text === 'string' ? body.output_text : '');
  const translation = (output || deltas).trim();
  if (!translation) reject('Responses completed without a translation');
  return translation;
}

export async function readTranslation(response) {
  const reject = (message, details) => fail(message + responseMetadata(response) + '.', details);
  if (!response.body) reject('Responses returned an empty body');
  const input = Readable.fromWeb(response.body);
  const lines = createInterface({ input, crlfDelay: Infinity });
  const data = [];
  const json = [];
  let format;
  let size = 0;
  let text = '';
  try {
    for await (const rawLine of lines) {
      const line = size === 0 ? rawLine.replace(/^\uFEFF/, '') : rawLine;
      size += line.length + 1;
      if (size > 1_048_576) reject('Responses exceeded the prototype response size limit');
      if (!format && line.trim()) {
        if (line.trimStart().startsWith('{')) {
          format = 'json';
        } else if (/^(?:data|event|id|retry)(?::|$)|^:/.test(line)) {
          format = 'sse';
        } else {
          reject('Responses did not return JSON or a valid event stream');
        }
      }
      if (format === 'json') {
        json.push(line);
        continue;
      }
      if (line === 'data') data.push('');
      if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      if (line !== '' || data.length === 0) continue;
      const raw = data.join('\n');
      data.length = 0;
      if (raw === '[DONE]') break;
      const event = JSON.parse(raw);
      if (!event || typeof event.type !== 'string') reject('Responses returned a malformed stream event');
      validateResponseSettings(event.response, reject);
      validateResponseSettings(event, reject);
      if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') text += event.delta;
      if (['response.failed', 'response.incomplete', 'error'].includes(event.type)) {
        const body = event.response ?? event;
        reject('Responses stream ended with ' + event.type + errorCode(body), { code: knownCode(body) });
      }
      if (event.type === 'response.completed') {
        if (event.response?.status != null && event.response.status !== 'completed') {
          reject('Responses reported a noncompleted result');
        }
        return completedText(event.response, text, reject);
      }
    }
    if (format === 'json') {
      const body = JSON.parse(json.join('\n'));
      if (body?.error != null || body?.type === 'error') {
        reject('Responses returned an error' + errorCode(body), { code: knownCode(body) });
      }
      validateResponseSettings(body, reject);
      if (body?.status !== 'completed') reject('Responses returned JSON without a completed response');
      return completedText(body, '', reject);
    }
  } catch (error) {
    if (error instanceof Diagnostic) throw error;
    reject('The Responses body could not be read');
  } finally {
    lines.close();
    input.destroy();
  }
  reject(format === 'sse' ? 'Responses stream ended before completion' : 'Responses returned an empty body');
}

export async function translate(accessToken, fetcher = fetch, {
  instructions,
  input = [{
    role: 'user',
    content: 'Give 4 natural Ukrainian translations for the English noun “trade-off”. Rank the most general first. For each Ukrainian option, include a short Ukrainian usage note and one short English example with a Ukrainian translation. Keep it concise.',
  }],
  text,
} = {}) {
  const headers = { Authorization: 'Bearer ' + accessToken };
  const catalogResponse = await request(resource + '/models', 'ChatGPT model catalog', { headers }, fetcher);
  const catalog = await readJson(catalogResponse, 'ChatGPT model catalog');
  if (!Array.isArray(catalog?.models)) fail('OpenAI returned an unexpected ChatGPT model catalog.');
  const model = catalog.models.find((entry) => entry?.visibility === 'list' && entry.slug === luna);
  if (!model) {
    fail('GPT-6 Luna (' + luna + ') is unavailable in the selected account’s ChatGPT model catalog.', {
      code: 'model_not_found',
    });
  }
  const response = await request(resource + '/responses', 'Responses', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({
      model: model.slug,
      reasoning: { effort: reasoningEffort },
      instructions,
      input,
      text,
      store: false,
      stream: true,
    }),
  }, fetcher);
  return readTranslation(response);
}
