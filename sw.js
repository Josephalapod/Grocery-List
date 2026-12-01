const CACHE_NAME = 'grocery-list-v28';
const ASSETS = [
  './',
  './index.html',
  './app.js',
  './styles.css',
  './sync.js',
  './firebase-config.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  'https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,300;0,9..40,500;0,9..40,700;1,9..40,300&family=Instrument+Serif&display=swap',
  // Firebase SDK, cached so the app can start (and queue changes) with no signal
  'https://www.gstatic.com/firebasejs/12.0.0/firebase-app.js',
  'https://www.gstatic.com/firebasejs/12.0.0/firebase-auth.js',
  'https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js',
];

// Install: cache core assets, bypassing the HTTP cache so we always store the freshest files
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.all(
        ASSETS.map((url) =>
          // {cache: 'reload'} forces a fresh network fetch, ignoring the browser HTTP cache.
          // This prevents caching a stale index.html during an update.
          fetch(new Request(url, { cache: 'reload' }))
            .then((resp) => { if (resp.ok) return cache.put(url, resp); })
            .catch(() => {})
        )
      );
    })
  );
  // Don't auto-skip — wait for the user to tap "Update" so they aren't interrupted mid-task
});

// Listen for the skip-waiting message from the page (user tapped "Update")
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Activate: clean old caches and take control
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;            // let POSTs (Firestore, sign-in) go straight to the network
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  const cacheableCrossOrigin =
    url.hostname === 'fonts.googleapis.com' ||
    url.hostname === 'fonts.gstatic.com' ||
    (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/'));

  // Everything else cross-origin (Firestore, Google sign-in, recipe proxies) is handled by the
  // browser directly — never cached, so sync data can't go stale.
  if (!sameOrigin && !cacheableCrossOrigin) return;

  // Network-FIRST for the page and the app's own files, so updates apply immediately when online.
  // Falls back to cache when offline (e.g. shopping in a store with no signal).
  const isDocument = sameOrigin && (req.mode === 'navigate' || req.destination === 'document' ||
                     url.pathname.endsWith('/') || url.pathname.endsWith('index.html'));
  const isAppFile = sameOrigin && /\/(app\.js|styles\.css|sync\.js|firebase-config\.js)$/.test(url.pathname);

  if (isDocument || isAppFile) {
    const cacheKey = isDocument ? './index.html' : req;
    event.respondWith(
      fetch(new Request(req, { cache: 'reload' }))
        .then((resp) => {
          if (resp && resp.ok) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, clone));
          }
          return resp;
        })
        .catch(() => caches.match(cacheKey).then((c) => c || (isDocument ? caches.match('./') : undefined)))
    );
    return;
  }

  // Cache-first for icons, fonts, and the versioned Firebase SDK
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((response) => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
        }
        return response;
      });
    })
  );
});
