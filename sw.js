// Keeps the app working offline. Bump VERSION whenever a shell file changes.
const VERSION = 'v7';
const SHELL = ['./', 'index.html', 'app.css', 'app.js', 'bg.svg', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open('meals-' + VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys
    .filter((k) => k.startsWith('meals-v') && k !== 'meals-' + VERSION)
    .map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;


  if (url.origin !== location.origin) return; // the sheet's API always goes to the network

  // App files: serve the saved copy at once, refresh it in the background
  e.respondWith(caches.open('meals-' + VERSION).then((c) => {
    const key = e.request.mode === 'navigate' ? 'index.html' : e.request;
    return c.match(key, { ignoreSearch: true }).then((hit) => {
      const fresh = fetch(e.request).then((res) => {
        if (res.ok && e.request.mode !== 'navigate') c.put(e.request, res.clone());
        return res;
      }).catch(() => hit || Response.error());
      return hit || fresh;
    });
  }));
});
