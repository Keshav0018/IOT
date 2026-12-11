/* PostureGuard service worker.
   - App shell works offline (live data still needs the backend).
   - Hashed build assets, icons and the 3D model are cached.
   - API calls and the WebSocket are never cached.
   - Clicking a notification focuses the open app (or opens it). */

const VERSION = 'pg-v5';
const SHELL = ['/', '/index.html', '/manifest.json', '/icons/icon-192.png?v=5', '/icons/icon-512.png?v=5'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const cacheable = (url) =>
  url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/') || url.pathname.endsWith('.glb');

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api') || url.pathname.startsWith('/ws')) return;

  // Pages: network first, fall back to the cached shell when offline.
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => { caches.open(VERSION).then((c) => c.put('/index.html', res.clone())); return res; })
        .catch(() => caches.match('/index.html')),
    );
    return;
  }

  // Static assets: cache first, refresh in the background.
  if (cacheable(url)) {
    e.respondWith(
      caches.open(VERSION).then(async (c) => {
        const hit = await c.match(req);
        const fresh = fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }).catch(() => hit);
        return hit || fresh;
      }),
    );
  }
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const tab = e.notification.data?.tab || 'alerts';
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      for (const w of wins) {
        w.postMessage({ type: 'open-tab', tab });
        if ('focus' in w) return w.focus();
      }
      return self.clients.openWindow(`/?tab=${tab}`);
    }),
  );
});
