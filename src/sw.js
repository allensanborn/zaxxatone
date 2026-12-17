// The service worker of the web page (see src/app.js). The build writes the version in, so
// every release has a cache of its own and takes the old one away.
//
// The game's own files, and only those, are kept. Each one is asked for from the network
// first, so that a new release is the one that opens; when the network does not answer in a
// few seconds, or is not there, the kept copy is given. Nothing is sent anywhere, nothing but
// a GET for one of this site's own addresses is touched, and nothing the player plays or
// saves passes through here.
/* global ZX_CACHE, ZX_FILES */
const CACHE = ZX_CACHE;
const FILES = ZX_FILES;
const WAIT = 4000; // ms to wait for the network before the kept copy is given

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(FILES.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('zaxxatone-') && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

async function fromNetwork(request) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), WAIT);
  try {
    const response = await fetch(new Request(request, { cache: 'no-cache' }), { signal: stop.signal });
    if (response.ok && response.type === 'basic') {
      const copy = response.clone();
      caches.open(CACHE).then((cache) => cache.put(request, copy));
    }
    return response;
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith(
    fromNetwork(request).catch(async () => {
      const cache = await caches.open(CACHE);
      const kept = await cache.match(request, { ignoreSearch: true });
      if (kept) return kept;
      // an address of the game's own that was never kept (the page opened at a path of its own)
      if (request.mode === 'navigate') {
        const page = await cache.match('index.html');
        if (page) return page;
      }
      return Response.error();
    }),
  );
});
