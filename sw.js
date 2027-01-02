// Офлайн кеш: първо мрежата (за да идват обновленията), при липса на интернет се ползва запазеното копие.
const CACHE = 'sredna-v11';
const CORE = ['./', 'index.html', 'style.css?v=11', 'sections.js?v=11', 'cameras.js?v=11', 'engine.js?v=11', 'app.js?v=11', 'manifest.webmanifest', 'data.json', 'icon.svg'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  const fonts = u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com';
  if (e.request.method !== 'GET' || (u.origin !== location.origin && !fonts)) return;
  e.respondWith(
    fetch(e.request).then(r => {
      if (r.ok || r.type === 'opaque') { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: u.origin === location.origin }).then(r => r || Response.error()))
  );
});
