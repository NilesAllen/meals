// Keeps the app working offline: app files come fresh from the network when it answers within a few seconds,
// else from the saved copy. Bump VERSION when the list of files changes.
const VERSION = 'v12';
const SHELL = ['./', 'index.html', 'app.css', 'app.js', 'bg.svg', 'backdrop.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];
const CACHE = 'meals-' + VERSION;

self.addEventListener('install', (e) => {
  // cache: 'reload' skips the browser's own cache (GitHub Pages lets it keep files 10 minutes)
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys
    .filter((k) => k.startsWith('meals-v') && k !== CACHE)
    .map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // the sheet's API always goes to the network

  const navigate = e.request.mode === 'navigate';
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const saved = () => c.match(navigate ? 'index.html' : e.request, { ignoreSearch: true });
    const fresh = fetch(e.request, { cache: 'no-cache' }).then((res) => {
      if (res.ok) c.put(navigate ? 'index.html' : e.request, res.clone());
      return res;
    });
    // weak signal in a shop: don't wait more than 3 seconds before using the saved copy
    const timeout = new Promise((resolve) => setTimeout(resolve, 3000));
    const res = await Promise.race([fresh.catch(() => null), timeout]);
    return res || (await saved()) || fresh;
  }));
});
