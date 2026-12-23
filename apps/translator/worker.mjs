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
const QUICK_ADD_TOKEN = /^[\da-f]{64}$/i;
const QUICK_ADD_ID = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
const QUICK_ADD_METHODS = ['GET', 'POST', 'DELETE'];
const QUICK_ADD_LIMIT = 10;
const QUICK_ADD_TTL_MS = 10 * 60_000;
const MICROSOFT_URL = 'https://api.cognitive.microsofttranslator.com';
const MICROSOFT_QUERY = '?api-version=3.0&from=en&to=uk';

function authorized(request, token) {
  const supplied = request.headers.get('Authorization')?.match(/^Bearer +(\S+)$/i)?.[1];
  if (!supplied) return false;

  const actualDigest = createHash('sha256').update(supplied).digest();
  const expectedDigest = createHash('sha256').update(token).digest();
  return timingSafeEqual(actualDigest, expectedDigest);
}

async function readText(request, contentType) {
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
    const body = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
    const input = contentType === 'text/plain' ? body : JSON.parse(body)?.text;
    if (typeof input !== 'string') return null;
    const text = input.trim();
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

async function quickAdd(request, url, env, headers, error) {
  const isPost = request.method === 'POST';
  const token = isPost ? env.QUICK_ADD_TOKEN : env.ACCESS_TOKEN;
  const tokenPattern = isPost ? QUICK_ADD_TOKEN : BEARER_TOKEN;
  if (typeof token !== 'string' || !tokenPattern.test(token) || env.QUICK_ADD_TOKEN === env.ACCESS_TOKEN) {
    return error('Quick Add unavailable', 503);
  }
  if (!authorized(request, token)) {
    headers.set('WWW-Authenticate', 'Bearer');
    return error('Unauthorized', 401);
  }

  const objectUrl = new URL('https://quick-add/quick-add');
  let text;
  if (isPost) {
    const contentType = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
    if (contentType !== 'application/json' && contentType !== 'text/plain') {
      return error('Expected application/json or text/plain', 415);
    }
    text = await readText(request, contentType);
    if (!text || !text.isWellFormed()) return error('Expected text between 1 and 200 characters', 400);
    if (!/[\p{L}\p{N}]/u.test(text)) return error('Select text with at least one letter or number', 400);
  } else if (request.method === 'DELETE') {
    const itemId = url.searchParams.get('id');
    if (!itemId || !QUICK_ADD_ID.test(itemId)) return error('Expected a Quick Add item ID', 400);
    objectUrl.searchParams.set('id', itemId);
  }

  try {
    const id = env.DAILY_QUOTA.idFromName('quick-add');
    const result = await env.DAILY_QUOTA.get(id).fetch(objectUrl.href, {
      method: request.method,
      body: text,
    });
    if (isPost && result.status === 204) return new Response('Open MyWords', { headers });
    if (isPost && result.status === 429) return error('Quick Add is full. Open MyWords to review the queued items.', 429);
    if (result.status === 204) return new Response(null, { status: 204, headers });
    if (request.method === 'GET' && result.status === 200) {
      headers.set('Content-Type', 'application/json');
      return new Response(result.body, { headers });
    }
  } catch {
    return error('Quick Add unavailable', 503);
  }
  return error('Quick Add unavailable', 503);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const isQuickAdd = url.pathname === '/quick-add';
    const methods = isQuickAdd ? QUICK_ADD_METHODS : ['POST'];
    const origin = request.headers.get('Origin');
    const headers = new Headers({ 'Cache-Control': 'no-store', Vary: 'Origin' });
    if (ORIGINS.has(origin)) headers.set('Access-Control-Allow-Origin', origin);
    const error = (message, status) => isQuickAdd && request.method === 'POST'
      ? new Response(message, { status, headers })
      : Response.json({ error: message }, { status, headers });

    if (origin !== null && !ORIGINS.has(origin)) return error('Origin not allowed', 403);
    if (!isQuickAdd && url.pathname !== '/translate') return error('Not found', 404);

    if (request.method === 'OPTIONS') {
      const requestedHeaders = (request.headers.get('Access-Control-Request-Headers') ?? '')
        .split(',').map((header) => header.trim().toLowerCase()).filter(Boolean);
      if (!ORIGINS.has(origin) || !methods.includes(request.headers.get('Access-Control-Request-Method'))
        || requestedHeaders.some((header) => !ALLOWED_HEADERS.has(header))) {
        return error('Preflight not allowed', 403);
      }
      headers.set('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
      headers.set('Access-Control-Allow-Methods', methods.join(', '));
      headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      return new Response(null, { status: 204, headers });
    }

    if (!methods.includes(request.method)) {
      headers.set('Allow', [...methods, 'OPTIONS'].join(', '));
      return error('Method not allowed', 405);
    }
    if (isQuickAdd) return quickAdd(request, url, env, headers, error);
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
    this.storage = state.storage;
    this.sql = this.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS daily_quota (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        day INTEGER NOT NULL,
        count INTEGER NOT NULL
      )
    `);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS quick_add (
        sequence INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        text TEXT NOT NULL UNIQUE,
        expires_at INTEGER NOT NULL
      )
    `);
  }

  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/quick-add') return this.quickAdd(request, url);
    if (request.method !== 'POST' || url.pathname !== '/consume') {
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

  async quickAdd(request, url) {
    if (request.method === 'GET') {
      const [item] = this.sql.exec(`
        SELECT id, text FROM quick_add WHERE expires_at > ? ORDER BY sequence LIMIT 1
      `, Date.now()).toArray();
      return item ? Response.json(item) : new Response(null, { status: 204 });
    }
    if (request.method === 'DELETE') {
      this.sql.exec('DELETE FROM quick_add WHERE id = ?', url.searchParams.get('id'));
      return new Response(null, { status: 204 });
    }
    if (request.method !== 'POST') return new Response(null, { status: 404 });

    const text = await request.text();
    const now = Date.now();
    this.sql.exec('DELETE FROM quick_add WHERE expires_at <= ?', now);
    const [duplicate] = this.sql.exec('SELECT 1 FROM quick_add WHERE text = ?', text).toArray();
    const admitted = duplicate || this.sql.exec(`
      INSERT INTO quick_add (id, text, expires_at)
      SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM quick_add) < ?
      RETURNING id
    `, crypto.randomUUID(), text, now + QUICK_ADD_TTL_MS, QUICK_ADD_LIMIT).toArray().length > 0;
    await this.scheduleQuickAddAlarm();
    return new Response(null, { status: admitted ? 204 : 429 });
  }

  async alarm() {
    this.sql.exec('DELETE FROM quick_add WHERE expires_at <= ?', Date.now());
    await this.scheduleQuickAddAlarm();
  }

  scheduleQuickAddAlarm() {
    const [{ expiresAt }] = this.sql.exec('SELECT MIN(expires_at) AS expiresAt FROM quick_add').toArray();
    // Submit alarm and SQL writes together without an intervening await.
    if (expiresAt !== null) return this.storage.setAlarm(expiresAt);
  }
}
