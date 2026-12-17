// The service worker of the web page (see src/app.js). The build writes in the cache's name,
// taken from what is in it, and the list of the files it keeps, so every release has a cache
// of its own and takes the old one away.
//
// The game's own files, and only those, are kept: the page, the sprite sheet, the manifest
// and the icons. Each one is asked for from the network first, so that a new release is the
// one that opens; when the network does not answer in a few seconds, is not there, or answers
// with an error, the kept copy is given. Nothing is sent anywhere, nothing but a GET for one
// of this site's own addresses is touched, and nothing the player plays or saves passes
// through here.
/* global ZX_CACHE, ZX_FILES */
const CACHE = ZX_CACHE;
const FILES = ZX_FILES;
const WAIT = 4000; // ms to wait for the network before the kept copy is given
const KEPT = new Set(FILES.map((name) => new URL(name, self.location).href));
const HOME = new URL('./', self.location).href;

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

// The address as it is kept: without a query, which none of the game's files has.
const plain = (url) => {
  const u = new URL(url);
  u.search = '';
  u.hash = '';
  return u.href;
};

// Keep a fresh copy of a file of the game's own, unless this worker's cache is gone (a newer
// release has taken its place) or the copy cannot be written: then nothing is kept.
async function keep(key, response) {
  try {
    if (!(await caches.has(CACHE))) return;
    await (await caches.open(CACHE)).put(key, response);
  } catch {
    /* a full disk, say: the copy that is there stays */
  }
}

async function fromNetwork(url, event) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), WAIT);
  try {
    // A request by its address alone, and not a copy of the browser's own request, which some
    // browsers do not let a worker remake; no-cache so that a new release is not missed for
    // the ten minutes the host lets a copy be reused.
    const response = await fetch(url, { cache: 'no-cache', credentials: 'same-origin', signal: stop.signal });
    if (response.ok && response.type === 'basic' && KEPT.has(url) && !response.redirected) event.waitUntil(keep(url, response.clone()));
    return response;
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  if (new URL(request.url).origin !== self.location.origin) return;
  const url = plain(request.url);
  const navigate = request.mode === 'navigate';
  event.respondWith(
    (async () => {
      const kept = async () => (await caches.open(CACHE)).match(url);
      let response = null;
      try {
        response = await fromNetwork(url, event);
      } catch {
        response = null; // no network, or too slow
      }
      if (response && response.ok) {
        // a page reached through a redirect may not be given for a navigation as it is
        return navigate && response.redirected ? Response.redirect(response.url, 302) : response;
      }
      const copy = await kept();
      if (copy) return copy;
      if (response) return response; // the host's own error, with nothing kept to give instead
      // an address under the game's that was never kept: its front page is
      if (navigate && url !== HOME && (await (await caches.open(CACHE)).match(HOME))) return Response.redirect(HOME, 302);
      return Response.error();
    })(),
  );
});
