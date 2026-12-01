// Offline cache for the app shell. Bump VERSION whenever index.html changes.
const VERSION = 'coach-v28';
const FILES = ['./', './index.html', './manifest.json', './icon-192.png', './icon-512.png', './apple-touch-icon.png', './restaurants.json', './sportcast-core.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Network first (so updates show up), fall back to cache when offline.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request)
      .then(res => {
        const copy = res.clone();
        caches.open(VERSION).then(c => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request).then(r => r || caches.match('./index.html')))
  );
});

// The app asks which version of this worker is running (shown in Settings).
self.addEventListener('message', e => { if (e.data === 'version' && e.source) e.source.postMessage({ version: VERSION }); });

// Background Sportcast alerts pushed by the scheduled GitHub job.
self.addEventListener('push', e => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch (_) { d = { title: 'Sportcast', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || '🏅 Sportcast', {
    body: d.body || '', tag: d.tag || 'coach-push', icon: 'icon-192.png', badge: 'icon-192.png', data: { open: 'weather' }
  }));
});

// Tapping a Sportcast alert opens (or focuses) Coach on the weather pop-up.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL('./?open=weather', self.registration.scope).href;
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) { if ('focus' in c) { c.postMessage({ open: 'weather' }); return c.focus(); } }
    return clients.openWindow(url);
  }));
});
