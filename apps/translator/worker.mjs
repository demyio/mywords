import { createHash, timingSafeEqual } from 'node:crypto';

const ORIGINS = new Set([
  'https://demyio.github.io',
  'capacitor://localhost',
  'http://localhost:4200',
  'http://127.0.0.1:4200',
]);
const ALLOWED_HEADERS = new Set(['authorization', 'content-type']);
const MAX_TEXT_LENGTH = 200;
const MAX_DICTIONARY_LENGTH = 100;
const MAX_BODY_BYTES = 4096;
const MAX_OPTIONS = 5;
const DAILY_LIMIT = 100;
const DAY_MS = 86_400_000;
const BEARER_TOKEN = /^[a-z\d._~+/-]{32,}=*$/i;
const MICROSOFT_URL = 'https://api.cognitive.microsofttranslator.com';
const MICROSOFT_QUERY = '?api-version=3.0&from=en&to=uk';

function authorized(request, token) {
  const supplied = request.headers.get('Authorization')?.match(/^Bearer +(\S+)$/i)?.[1];
  if (!supplied) return false;

  const actualDigest = createHash('sha256').update(supplied).digest();
  const expectedDigest = createHash('sha256').update(token).digest();
  return timingSafeEqual(actualDigest, expectedDigest);
}

async function readText(request) {
  if (!request.body || Number(request.headers.get('Content-Length')) > MAX_BODY_BYTES) return null;

  const reader = request.body.getReader();
  const bytes = new Uint8Array(MAX_BODY_BYTES);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => {});
        return null;
      }
      bytes.set(value, length);
      length += value.length;
    }
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
    if (typeof body?.text !== 'string') return null;
    const text = body.text.trim();
    return text && [...text].length <= MAX_TEXT_LENGTH ? text : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

async function microsoft(path, text, key) {
  const signal = AbortSignal.timeout(4000);
  const response = await fetch(MICROSOFT_URL + path + MICROSOFT_QUERY, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Ocp-Apim-Subscription-Key': key,
    },
    body: JSON.stringify([{ Text: text }]),
    redirect: 'manual',
    signal,
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new Error('Translator unavailable');
  }
  const result = await response.json();
  return Array.isArray(result?.[0]?.translations) ? result[0].translations : [];
}

function comparisonKey(value) {
  return value.normalize('NFC').toLowerCase()
    .replace(/[ʼ’‘‛]/gu, "'")
    .replace(/\s+/gu, ' ')
    .replace(/[.!?…]+$/u, '')
    .trim();
}

function inflectionStem(word) {
  if (!/^[а-яіїєґ']{4,}$/u.test(word)) return null;
  // Match common Ukrainian adjective and noun endings only when a sizeable stem remains.
  return word.match(/^([а-яіїєґ']{4,}?)(?:ими|іми|ого|ього|ому|ьому|ої|ею|ою|ий|ій|им|ім|ом|ем|єм|ами|ями|ів|ові|еві|єві|ах|ях|а|я|е|є|і|и|у|ю|о)$/u)?.[1] ?? word;
}

function distinctOptions(candidates) {
  const options = [];
  const keys = new Set();
  const stems = new Set();
  for (const { display, normalized } of candidates) {
    if (typeof display !== 'string' || !display.trim()) continue;
    const value = display.trim();
    const key = comparisonKey(value);
    const normalizedKey = typeof normalized === 'string' ? comparisonKey(normalized) : key;
    const stem = inflectionStem(normalizedKey);
    if (keys.has(key) || keys.has(normalizedKey) || (stem && stems.has(stem))) continue;

    options.push(value);
    keys.add(key);
    keys.add(normalizedKey);
    if (stem) stems.add(stem);
    if (options.length === MAX_OPTIONS) break;
  }
  return options;
}

async function translate(text, key) {
  // The dictionary supports at most 100 characters, including whitespace.
  const dictionary = () => microsoft('/dictionary/lookup', text, key).catch(() => []);
  const entries = [...text].length <= MAX_DICTIONARY_LENGTH ? dictionary() : Promise.resolve([]);
  const getBase = async () => {
    const translations = await microsoft('/translate', text, key);
    if (typeof translations[0]?.text !== 'string' || !translations[0].text.trim()) {
      throw new Error('Empty translation');
    }
    return { display: translations[0].text };
  };

  const [alternatives, base] = /\s/u.test(text)
    ? await Promise.all([entries, getBase()])
    : [await entries, null];
  const candidates = alternatives
    .filter((entry) => typeof (entry?.displayTarget ?? entry?.normalizedTarget) === 'string')
    .sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))
    .map(({ displayTarget, normalizedTarget }) => ({
      display: displayTarget?.trim() ? displayTarget : normalizedTarget,
      normalized: normalizedTarget,
    }));

  if (base) candidates.unshift(base);
  const options = distinctOptions(candidates);
  return options.length ? options : distinctOptions([await getBase()]);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    const headers = new Headers({ 'Cache-Control': 'no-store', Vary: 'Origin' });
    if (ORIGINS.has(origin)) headers.set('Access-Control-Allow-Origin', origin);
    const error = (message, status) => Response.json({ error: message }, { status, headers });

    if (origin !== null && !ORIGINS.has(origin)) return error('Origin not allowed', 403);
    if (new URL(request.url).pathname !== '/translate') return error('Not found', 404);

    if (request.method === 'OPTIONS') {
      const requestedHeaders = (request.headers.get('Access-Control-Request-Headers') ?? '')
        .split(',').map((header) => header.trim().toLowerCase()).filter(Boolean);
      if (!ORIGINS.has(origin) || request.headers.get('Access-Control-Request-Method') !== 'POST'
        || requestedHeaders.some((header) => !ALLOWED_HEADERS.has(header))) {
        return error('Preflight not allowed', 403);
      }
      headers.set('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
      headers.set('Access-Control-Allow-Methods', 'POST');
      headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      return new Response(null, { status: 204, headers });
    }

    if (request.method !== 'POST') {
      headers.set('Allow', 'POST, OPTIONS');
      return error('Method not allowed', 405);
    }
    if (typeof env.ACCESS_TOKEN !== 'string' || !BEARER_TOKEN.test(env.ACCESS_TOKEN)) {
      return error('Translation unavailable', 503);
    }
    if (!authorized(request, env.ACCESS_TOKEN)) {
      headers.set('WWW-Authenticate', 'Bearer');
      return error('Unauthorized', 401);
    }
    if (!env.TRANSLATOR_KEY) return error('Translation unavailable', 503);
    if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return error('Expected application/json', 415);
    }
    const text = await readText(request);
    if (!text) return error('Expected text between 1 and 200 characters', 400);

    try {
      const id = env.DAILY_QUOTA.idFromName('global');
      const quota = await env.DAILY_QUOTA.get(id).fetch('https://daily-quota/consume', { method: 'POST' });
      if (quota.status === 429) {
        headers.set('Retry-After', quota.headers.get('Retry-After'));
        headers.set('Access-Control-Expose-Headers', 'Retry-After');
        return error('Daily translation limit reached', 429);
      }
      if (quota.status !== 204) return error('Translation unavailable', 503);
    } catch {
      return error('Translation unavailable', 503);
    }

    try {
      return Response.json({ options: await translate(text, env.TRANSLATOR_KEY) }, { headers });
    } catch {
      return error('Translation provider unavailable', 502);
    }
  },
};

export class DailyQuota {
  constructor(state) {
    this.sql = state.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS daily_quota (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        day INTEGER NOT NULL,
        count INTEGER NOT NULL
      )
    `);
  }

  fetch(request) {
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/consume') {
      return new Response(null, { status: 404 });
    }
    const now = Date.now();
    const day = Math.floor(now / DAY_MS);
    // A single statement checks and reserves quota atomically across callers.
    const admitted = this.sql.exec(`
      INSERT INTO daily_quota (id, day, count) VALUES (1, ?, 1)
      ON CONFLICT(id) DO UPDATE SET day = excluded.day,
        count = CASE WHEN excluded.day > daily_quota.day THEN 1 ELSE daily_quota.count + 1 END
      WHERE excluded.day > daily_quota.day
        OR (excluded.day = daily_quota.day AND daily_quota.count < ?)
      RETURNING count
    `, day, DAILY_LIMIT).toArray().length > 0;

    if (admitted) return new Response(null, { status: 204 });
    const retryAfter = Math.ceil(((day + 1) * DAY_MS - now) / 1000);
    return new Response(null, { status: 429, headers: { 'Retry-After': String(retryAfter) } });
  }
}
