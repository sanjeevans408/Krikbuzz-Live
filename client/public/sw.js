const CACHE_NAME = 'krikbuzz-live-v2';

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const response = await fetch('/asset-manifest.json', { cache: 'no-store' });
    if (!response.ok) throw new Error('Cannot load offline asset manifest');
    const entries = Object.values(await response.json());
    const files = entries.flatMap(entry => [entry.file, ...(entry.css ?? []), ...(entry.assets ?? [])]);
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll([...new Set(['/index.html', '/manifest.json', ...files.map(file => '/' + file)])]);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('krikbuzz-live-') && key !== CACHE_NAME).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws')) {
    return;
  }

  const navigation = event.request.mode === 'navigate';
  const key = navigation ? '/index.html' : event.request;
  event.respondWith((async () => {
    let response;
    try {
      response = await fetch(event.request);
    } catch {
      return (await (await caches.open(CACHE_NAME)).match(key)) ?? Response.error();
    }
    if (response.ok) {
      const copy = response.clone();
      event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.put(key, copy)).catch(() => undefined));
    }
    return response;
  })());
});
