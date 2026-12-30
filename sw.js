// Keeps the app itself on the phone. Songs are in IndexedDB, not here.
// Change the number whenever any file below changes.
const NAME = 'talub-pleng-4';
const FILES = ['./', 'style.css', 'lib.js', 'app.js', 'mp3-worker.js', 'lame.js', 'manifest.webmanifest', 'font-thai.woff2', 'font-latin.woff2', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil((async () => {
  await (await caches.open(NAME)).addAll(FILES.map(f => new Request(f, { cache: 'reload' })));
  await self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil((async () => {
  // Other sites share this address, so only this app's old copies are removed.
  for (const k of await caches.keys()) if (k.startsWith('talub-pleng-') && k !== NAME) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith((async () => {
    const c = await caches.open(NAME);
    return await c.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreSearch: true }) || fetch(e.request);
  })());
});
