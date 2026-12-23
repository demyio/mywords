const version = '__MYWORDS_CACHE_VERSION__';
const assets = '__MYWORDS_PRECACHE_ASSETS__';
const scope = self.registration.scope;
const cachePrefix = 'mywords:' + scope + ':';
const cacheName = cachePrefix + version;
const indexUrl = new URL('index.html', scope).href;
const assetUrls = new Map(assets.map(([file, integrity]) => [new URL(file, scope).href, integrity]));

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(Array.from(assetUrls, ([url, integrity]) => new Request(url, {
      cache: 'reload',
      redirect: 'error',
      integrity,
    })));
  })());
});

// The browser keeps the previous worker active while its pages are open.
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter((name) => name.startsWith(cachePrefix) && name !== cacheName)
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const isAppNavigation = request.mode === 'navigate'
    && (url.origin + url.pathname === scope || url.origin + url.pathname === indexUrl);
  const cacheKey = isAppNavigation ? indexUrl : url.href;
  if (!assetUrls.has(cacheKey)) return;

  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return await cache.match(cacheKey) ?? fetch(request);
  })());
});
