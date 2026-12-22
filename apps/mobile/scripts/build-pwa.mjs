import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const output = new URL('../dist-pwa/browser/', import.meta.url);
const directory = fileURLToPath(output);
const indexUrl = new URL('index.html', output);
const index = await readFile(indexUrl, 'utf8');
const head = [
  '  <meta name="mywords-static" content="true">',
  '  <link rel="manifest" href="manifest.webmanifest">',
  '  <link rel="icon" href="icons/mywords-192.png" type="image/png">',
  '  <link rel="apple-touch-icon" href="icons/mywords-192.png">',
].join('\n');

await writeFile(indexUrl, index.replace('</head>', head + '\n</head>'));

const worker = await readFile(new URL('../src/pwa/service-worker.js', import.meta.url), 'utf8');
const entries = await readdir(directory, { recursive: true, withFileTypes: true });
const paths = entries
  .filter((entry) => entry.isFile() && entry.name !== 'service-worker.js' && entry.name !== '.nojekyll')
  .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
  .sort();
const assets = await Promise.all(paths.map(async (path) => {
  const url = path.split(sep).map(encodeURIComponent).join('/');
  const digest = createHash('sha256').update(await readFile(join(directory, path))).digest('base64');
  return [url, 'sha256-' + digest];
}));
const precache = JSON.stringify(assets);
const version = createHash('sha256').update(worker).update(precache).digest('hex');

await writeFile(new URL('service-worker.js', output), worker
  .replace("'__MYWORDS_CACHE_VERSION__'", JSON.stringify(version))
  .replace("'__MYWORDS_PRECACHE_ASSETS__'", precache));
await writeFile(new URL('.nojekyll', output), '');
