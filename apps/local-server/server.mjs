import { createServer } from 'node:http';
import { once } from 'node:events';
import { secret } from '../../experiments/chatgpt-translation/protocol.mjs';
import { ApiError, chatgptConnection } from './chatgpt.mjs';
import { parseEnglish } from './translation.mjs';

const host = '127.0.0.1';
const apiPrefix = '/api/chatgpt/';
const maxBodyBytes = 4096;

function reply(response, status, data, headers = {}) {
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    ...headers,
  });
  response.end(data === undefined ? undefined : typeof data === 'string' ? data : JSON.stringify(data));
}

function callbackPage(response, outcome) {
  const nonce = secret();
  const complete = outcome === 'connected';
  const message = complete ? 'Connected to ChatGPT. You can close this window.'
    : outcome === 'failed' ? 'Could not connect to ChatGPT. Check that you approved plan access and try again from MyWords.'
      : 'This sign-in attempt is missing or expired. Start again from MyWords.';
  const script = "history.replaceState(null, '', '/auth/result');" + (complete ? 'window.close();' : '');
  reply(response, complete ? 200 : 400, `<!doctype html><html lang="en"><meta charset="utf-8">
<title>MyWords ChatGPT sign-in</title><h1>${message}</h1><script nonce="${nonce}">${script}</script></html>`, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; script-src 'nonce-${nonce}'`,
    'Cross-Origin-Opener-Policy': 'same-origin',
  });
}

async function readObject(request) {
  const type = request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  if (type !== 'application/json') throw new ApiError(415, 'INVALID_INPUT');
  if (Number(request.headers['content-length']) > maxBodyBytes) throw new ApiError(413, 'INVALID_INPUT');
  const chunks = [];
  let bytes = 0;
  // Keep the response writable when rejecting a chunked request above the limit.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBodyBytes) throw new ApiError(413, 'INVALID_INPUT');
    chunks.push(chunk);
  }

  let body;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new ApiError(400, 'INVALID_INPUT');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'INVALID_INPUT');
  return body;
}

export async function startLocalServer({ port, webPort, store, fetcher }) {
  const origins = new Set([`http://localhost:${webPort}`, `http://127.0.0.1:${webPort}`]);
  let connection;
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (request, response) => {
    try {
      const authority = host + ':' + server.address().port;
      const origin = 'http://' + authority;
      if (request.headers.host !== authority || !request.url?.startsWith('/') || /^\/[/\\]/.test(request.url)) {
        throw new ApiError(400, 'INVALID_REQUEST');
      }
      const url = new URL(request.url, origin);
      if (url.origin !== origin) throw new ApiError(400, 'INVALID_REQUEST');
      if (!connection) throw new ApiError(503, 'SERVICE_UNAVAILABLE');
      if (request.method === 'GET' && url.pathname === '/auth/callback') {
        callbackPage(response, await connection.complete(url.searchParams));
        return;
      }
      if (request.method === 'GET' && url.pathname.startsWith('/auth/start/')) {
        const location = connection.start(url.pathname.slice('/auth/start/'.length));
        if (!location) throw new ApiError(404, 'SIGN_IN_FAILED');
        reply(response, 303, undefined, { Location: location, 'Cross-Origin-Opener-Policy': 'same-origin' });
        return;
      }
      if (!url.pathname.startsWith(apiPrefix) || url.search) throw new ApiError(404, 'NOT_FOUND');

      const requestOrigin = request.headers.origin;
      if ((requestOrigin !== undefined && !origins.has(requestOrigin)) || request.headers['sec-fetch-site'] === 'cross-site') {
        throw new ApiError(403, 'INVALID_ORIGIN');
      }
      const endpoint = url.pathname.slice(apiPrefix.length);
      if (endpoint === 'status' && request.method === 'GET') {
        reply(response, 200, connection.status());
        return;
      }
      if (!['sign-in', 'cancel-sign-in', 'translate', 'disconnect'].includes(endpoint)) throw new ApiError(404, 'NOT_FOUND');
      if (request.method !== 'POST') throw new ApiError(405, 'INVALID_REQUEST');
      if (!origins.has(requestOrigin)) throw new ApiError(403, 'INVALID_ORIGIN');

      const body = await readObject(request);
      if (endpoint === 'translate') {
        const english = parseEnglish(body);
        if (!english) throw new ApiError(400, 'INVALID_INPUT');
        reply(response, 200, { options: await connection.translate(english) });
      } else if (endpoint === 'cancel-sign-in') {
        if (typeof body.attemptId !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.attemptId)
          || Object.keys(body).length !== 1) throw new ApiError(400, 'INVALID_INPUT');
        await connection.cancel(body.attemptId);
        reply(response, 200, {});
      } else {
        if (Object.keys(body).length) throw new ApiError(400, 'INVALID_INPUT');
        if (endpoint === 'sign-in') reply(response, 200, await connection.begin());
        else {
          await connection.disconnect();
          reply(response, 200, {});
        }
      }
    } catch (error) {
      if (!response.headersSent) {
        const failure = error instanceof ApiError ? error : new ApiError(503, 'SERVICE_UNAVAILABLE');
        reply(response, failure.status, { code: failure.code }, request.complete ? {} : { Connection: 'close' });
      }
    }
  });
  server.listen(port, host);
  await once(server, 'listening');
  try {
    connection = await chatgptConnection(store, 'http://' + host + ':' + server.address().port, fetcher);
  } catch {
    // Keep the offline app usable if the saved credentials cannot be read safely.
    console.error('MyWords could not load its protected ChatGPT credentials.');
  }
  return server;
}
