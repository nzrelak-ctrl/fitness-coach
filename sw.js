// Offline cache for the app shell. Bump VERSION whenever index.html changes.
const VERSION = 'coach-v48';
const FILES = ['./', './index.html', './manifest.json', './icon-192.png', './icon-512.png', './apple-touch-icon.png', './restaurants.json', './sportcast-core.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== 'coach-status').map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Network first (so updates show up), fall back to cache when offline.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  // Pages themselves skip the browser's HTTP cache, so a reopen always gets the newest app.
  const page = e.request.mode === 'navigate' || /\/(index\.html)?$/.test(new URL(e.request.url).pathname);
  e.respondWith(
    (page ? fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' }) : fetch(e.request))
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

// Today's status, written by the app (habits done, food logged) so reminders can say what's left.
async function todayStatus() {
  try { const c = await caches.open('coach-status'); const r = await c.match(new URL('coach-status.json', self.registration.scope).href); return r ? await r.json() : null; } catch (_) { return null; }
}
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function reminderText(kind, st) {
  const fresh = st && st.date === localDay();
  if (kind === 'habits') {
    if (!fresh) return ['📋 Habits check-in', "You haven't logged any habits today — tap to check them off."];
    const h = st.habits; if (!h.total) return ['📋 Habits check-in', 'Add a habit to start tracking.'];
    if (h.done >= h.total) return [`✅ All ${h.total} habits done today`, 'Nice work — streak safe.'];
    return [`📋 ${h.total - h.done} habit${h.total - h.done === 1 ? '' : 's'} left today`, h.missing.slice(0, 4).join(' · ')];
  }
  if (!fresh || !st.food.cal) return ['🍽️ Log your meals', `Nothing logged yet today${fresh && st.food.target ? ` — target ${st.food.target.toLocaleString()} cal` : ''}.`];
  const f = st.food, left = f.target - f.cal;
  return [`🍽️ ${f.cal.toLocaleString()} of ${f.target.toLocaleString()} cal logged`, `Protein ${f.p} / ${f.pt} g · ${left > 0 ? left.toLocaleString() + ' cal to go' : 'target reached'} · ${f.meals} meal${f.meals === 1 ? '' : 's'} logged`];
}
// Pushes from the scheduled GitHub job: Sportcast alerts, or habit/food reminders composed from today's status.
self.addEventListener('push', e => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch (_) { d = { title: 'Sportcast', body: e.data ? e.data.text() : '' }; }
  e.waitUntil((async () => {
    let title = d.title || '🏅 Sportcast', body = d.body || '', open = 'weather', tag = d.tag || 'coach-push';
    if (d.type === 'reminder') { [title, body] = reminderText(d.kind, await todayStatus()); open = d.kind === 'habits' ? 'habits' : 'nutrition'; tag = 'coach-rem-' + d.kind; }
    await self.registration.showNotification(title, { body, tag, icon: 'icon-192.png', badge: 'icon-192.png', data: { open } });
  })());
});

// Tapping a Sportcast alert opens (or focuses) Coach on the weather pop-up.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const open = (e.notification.data && e.notification.data.open) || 'weather';
  const url = new URL('./?open=' + open, self.registration.scope).href;
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) { if ('focus' in c) { c.postMessage({ open }); return c.focus(); } }
    return clients.openWindow(url);
  }));
});
