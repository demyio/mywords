const version = "e6161552594f0e3bd2de9ba2b285dc5a742c9683a7ab8bc95e3033e8a1d9f9d5";
const assets = [["chunk-3EFYDMJ7.js","sha256-rEjAEA9A7shGQIhYPQw3aspcUVzEmCWYa3w7CG9jELU="],["chunk-4HZ3DKKQ.js","sha256-5aPqCvgJQyk36rREgZrrfwMNtGK4KB3Aej0g3U+nWzo="],["chunk-4OT3PZMY.js","sha256-OFhfXk1WriBZVigRLYOc3Yl5Xh+GKkZ/OKPwXZ7vUig="],["chunk-6H4QVM52.js","sha256-JKCDTOjEA1hmRgvPrkxuAnBb1+ZCCi9AyG1nUd/hZsA="],["chunk-7HQYY72S.js","sha256-hcw968sXoIEceam2scFYCwI9BxKkqTd+hCSZRR1U+Is="],["chunk-A5H2B3VZ.js","sha256-5Lb1uo/S9gtq3qmTHPeg+82d24dnOaOn9IX9w32QSqQ="],["chunk-AI2ZMC5I.js","sha256-EZ9LFNi15kwj62qBtlQw3as7TmuRXAtEE1n6kafs7EY="],["chunk-BPFXRGYH.js","sha256-PILBy5FGXCTKAShYAU98ZwM9UGYy3NxaQlpkPaMYGyU="],["chunk-DAECIBYA.js","sha256-vyQUhvhLdwQN3xFVu28DRwzYXwLXbc+MTYnlx7Cmovk="],["chunk-HRL2NXOJ.js","sha256-FKG4NTtjSg+qBtcvhabD09LBTC3jVHG/cnKtOBLXZaw="],["chunk-JAAH5F7W.js","sha256-SfXKmDHIs6r7PHtlcAP2NPDfmCy9ofuqfHHoJiaQxlE="],["chunk-JEQNWL4N.js","sha256-BbRne4bFGNI8b1jYUa+iFHcm4RO0n+UysiiPw3+n2z4="],["chunk-KABXJA3U.js","sha256-M2oQOl35dJNDPEjjskCQeE0BNg5K6oeOd8gzQHpLzLk="],["chunk-LT7DJAMN.js","sha256-S6kowr0/V14dgmzFV96C2UxtpbRCIGy7a06SO399p9s="],["chunk-O6WH7KIH.js","sha256-6hTAbG69nejLNtKkqFyPKNn7wSh3BF3WOjSHLTjMyrU="],["chunk-P2JUZS63.js","sha256-vl0bjosGZZIYGbrwqo2XRzeyBom788I83fBD31AyCic="],["chunk-PLWXK5H7.js","sha256-zuaYm4hZ37Gny0Intdif0edfgB0AyqGgFJSrmjphsTY="],["chunk-PPTSQUYY.js","sha256-HoauxpznV+JNN7/TFA8COV5p6YcAVimEGW3oWfdRdbM="],["chunk-RMGZRA47.js","sha256-+yJ/cXLd/hGm+qRAr4NcbVg7V3uUvPko5gLj8sE0U48="],["chunk-RWCTPDJL.js","sha256-hePCeR3MVKUd5M9+mO8K+W852hCuFIoRR1RrdbG2wlI="],["chunk-XIOMQ3HO.js","sha256-vYjtHYKyNx4tkwvEfL0AgQSh1wJ9xr5JYhO/qHTnDT4="],["chunk-YZJTKFM2.js","sha256-M6Z9Lb8usyw80PlgAQSL4ZVTPhu4cQs5Qmbvb4u/huY="],["icons/mywords-192.png","sha256-DVhqe4S/B79tzTM5xMmwhmRMuKsLCpbMnzD5Zz6WMdg="],["icons/mywords-512.png","sha256-/oThgJGbyLGx//rcoUff2PT7M0PjwC9c4FK/UO7nw5U="],["index.html","sha256-QYrNTiQnfB0Z5V7scEoaaRaqk4OeeP19lNHOkj1cmlI="],["main-QKDTZOF2.js","sha256-kcPouYHynv37UePlpgkYpMzddd+M3F+NDNOzFLQ6mXY="],["manifest.webmanifest","sha256-VQM5SXcvCDNJFvnRYGAFWlPI29no1Cdxqixz/Kx56pc="],["media/inter-cyrillic-ext-wght-normal-KYIFHQ2G.woff2","sha256-Pb38gSNL14YGfXaZMfHQkGxo0oaA9kK1o/Lee0arsP4="],["media/inter-cyrillic-wght-normal-22S7TSLS.woff2","sha256-Htz9AK3SSrfT1WFcWB68/LBfGEkGeQktJe05VR26CGw="],["media/inter-greek-ext-wght-normal-Q4WYHGL6.woff2","sha256-n01FffWB+XEWqAHruzF/Qv0YwVNirGNiLc14PXV955g="],["media/inter-greek-wght-normal-7XRPW5LN.woff2","sha256-MgDC+jauHqm/MJCInpw/uXyrRCLfVRQA60bC3KPJOuM="],["media/inter-latin-ext-wght-normal-V74QC5SE.woff2","sha256-i/sCWV9epbCGl5MAggfCs82fi+u0dgxT92HCPF2AsRA="],["media/inter-latin-wght-normal-6JQDYOT4.woff2","sha256-dgc1Txx8Ov+qg9XvvHCzVSjV9KnSl29VN8IaX/ycqpA="],["media/inter-vietnamese-wght-normal-XGHTK6VE.woff2","sha256-s9Suj2onmvvGaT3vFVTf3XJao14/7w3tCeInxkSoWL4="],["polyfills-YMBILSHJ.js","sha256-Fcb1hwe5sZEW/eOj9qDOnPg0J9ZKkelcuR/hBWw9phY="],["styles-CDWX2ZDR.css","sha256-Mm4JMcupwomeo+eWH++zia2Ab0KxoeogZN/XSW6ITfI="]];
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
