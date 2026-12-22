import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
const root = new URL('../apps/mobile/dist-pwa/browser/', import.meta.url);
const types = { js: 'text/javascript', css: 'text/css', html: 'text/html', png: 'image/png',
  webmanifest: 'application/manifest+json', woff2: 'font/woff2', svg: 'image/svg+xml' };
createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    if (!path.startsWith('/mywords/')) throw Error();
    const file = new URL(path.slice(9) || 'index.html', root);
    if (!file.href.startsWith(root.href)) throw Error();
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': types[file.pathname.split('.').pop()] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404).end(); }
}).listen(4387, '127.0.0.1');
