import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import {
  beginAuthorization, Diagnostic, exchangeAuthorization, luna, secret, stateMatches, translate, validClientId,
} from './protocol.mjs';

const host = '127.0.0.1';
const callback = '/auth/callback';
const settings = process.env.MYWORDS_CHATGPT_CONFIG_DIR ?? join(homedir(), '.config', 'mywords-chatgpt-poc');
const usage = 'Usage: node run.mjs [--new | --client ISSUED_CLIENT_ID]';

async function privateJson(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.mode & 0o077 || info.uid !== process.getuid()) {
    throw new Diagnostic('The prototype settings files must be regular files owned by you with mode 0600.');
  }
  return JSON.parse(await readFile(path, 'utf8'));
}

async function saveJson(path, value, keepExisting = false) {
  const temp = join(settings, '.' + randomUUID() + '.tmp');
  await writeFile(temp, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx' });
  try {
    if (keepExisting) {
      await link(temp, path).catch((error) => { if (error.code !== 'EEXIST') throw error; });
    } else {
      await rename(temp, path);
    }
  } finally {
    await unlink(temp).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  }
}

async function prepareSettings(args) {
  if (!isAbsolute(settings)) throw new Diagnostic('MYWORDS_CHATGPT_CONFIG_DIR must be an absolute path.');
  await mkdir(settings, { recursive: true, mode: 0o700 });
  const info = await lstat(settings);
  if (!info.isDirectory() || info.mode & 0o077 || info.uid !== process.getuid()) {
    throw new Diagnostic('The prototype settings directory must be owned by you with mode 0700.');
  }
  const hostPath = join(settings, 'host.json');
  try {
    await lstat(hostPath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await saveJson(hostPath, { hostId: 'urn:uuid:' + randomUUID() }, true);
  }
  const { hostId } = await privateJson(hostPath);
  if (typeof hostId !== 'string' || !/^urn:uuid:[a-f0-9-]{36}$/.test(hostId)) {
    throw new Diagnostic('The local ChatGPT host registration is invalid.');
  }

  const records = (await readdir(settings)).filter((name) => /^client-[a-zA-Z0-9_-]+\.json$/.test(name));
  let selected;
  if (args[0] === '--client') {
    selected = 'client-' + args[1] + '.json';
    if (!records.includes(selected)) throw new Diagnostic('The selected client ID has no local registration.');
  } else if (args.length === 0) {
    if (records.length > 1) {
      const ids = records.map((name) => name.slice(7, -5)).join(', ');
      throw new Diagnostic('Choose a registration with --client. Local client IDs: ' + ids);
    }
    [selected] = records;
  }
  const registration = selected ? await privateJson(join(settings, selected)) : undefined;
  if (registration && (!validClientId(registration.clientId) || typeof registration.subject !== 'string'
    || selected !== 'client-' + registration.clientId + '.json' || !registration.subject.trim())) {
    throw new Diagnostic('The selected ChatGPT client registration is invalid.');
  }
  return { hostId, registration };
}

function respond(res, status, body = '', headers = {}) {
  res.writeHead(status, {
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; form-action 'self' https://auth.openai.com; frame-ancestors 'none'; base-uri 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Content-Type': 'text/plain; charset=utf-8',
    ...headers,
  });
  res.end(body);
}

async function main(args) {
  if (!(args.length === 0 || (args.length === 1 && args[0] === '--new')
    || (args.length === 2 && args[0] === '--client' && validClientId(args[1])))) {
    throw new Diagnostic(usage);
  }
  const { hostId, registration } = await prepareSettings(args);
  const start = '/start/' + secret();
  const done = '/result/' + secret();
  let attempt;
  let started = false;
  let result;

  const server = createServer(async (req, res) => {
    const authority = host + ':' + server.address().port;
    const origin = 'http://' + authority;
    if (req.headers.host !== authority || !req.url?.startsWith('/') || req.url.startsWith('//')) {
      respond(res, 400, 'Invalid loopback request.');
      return;
    }
    const url = new URL(req.url, origin);
    if (req.method === 'GET' && url.pathname === start) {
      respond(res, 200, `<!doctype html><html lang="en"><meta charset="utf-8">
<title>MyWords translation prototype</title><h1>MyWords translation prototype</h1>
<p>Translate “trade-off” into Ukrainian with GPT-6 Luna using your ChatGPT plan.</p>
<form method="post"><button type="submit">Continue with ChatGPT</button></form></html>`, {
        'Content-Type': 'text/html; charset=utf-8',
        'Referrer-Policy': 'same-origin',
      });
    } else if (req.method === 'POST' && url.pathname === start && req.headers.origin === origin) {
      if (started) {
        respond(res, 409, 'This sign-in attempt has already started. Restart the prototype for another attempt.');
        return;
      }
      started = true;
      attempt = beginAuthorization(origin + callback, hostId, registration);
      respond(res, 303, '', { Location: attempt.url.href });
    } else if (req.method === 'GET' && url.pathname === callback) {
      if (!attempt || !stateMatches(url.searchParams, attempt.state)) {
        respond(res, 400, 'No matching sign-in attempt.');
        return;
      }

      const pending = attempt;
      attempt = undefined;
      respond(res, 303, '', { Location: done });
      try {
        const { registration: verified, accessToken } = await exchangeAuthorization(url.searchParams, pending);
        await saveJson(join(settings, 'client-' + verified.clientId + '.json'), verified);
        if (!accessToken) throw new Diagnostic('The grant is missing the scopes required for ChatGPT plan usage.');
        const translation = await translate(accessToken);
        result = 'GPT-6 Luna (' + luna + '), medium reasoning\n\n' + translation;
        console.log(result);
      } catch (error) {
        result = error instanceof Diagnostic ? error.message : 'The prototype encountered an unexpected local error.';
        console.error(result);
      }
    } else if (req.method === 'GET' && url.pathname === done) {
      if (result === undefined) {
        respond(res, 200, `<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="refresh" content="2"><title>MyWords translation in progress</title>
<h1>MyWords translation in progress</h1><p>Verifying your ChatGPT sign-in and requesting the translation.</p></html>`, {
          'Content-Type': 'text/html; charset=utf-8',
        });
      } else {
        respond(res, 200, result);
      }
    } else {
      respond(res, 404, 'Page unavailable.');
    }
  });
  server.listen(0, host);
  server.on('listening', () => {
    console.log('Open this local URL to start the translation: http://' + host + ':' + server.address().port + start);
  });
  server.on('error', () => {
    console.error('Could not start the loopback listener.');
    process.exitCode = 1;
  });
  setTimeout(() => server.close(), 10 * 60 * 1000).unref();
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error instanceof Diagnostic ? error.message : 'Could not prepare local prototype settings. Verify the directory is writable and its JSON is valid.');
  process.exitCode = 1;
});
