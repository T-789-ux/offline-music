// Keeps the app itself on the phone. Songs are in IndexedDB, not here.
// Change the number whenever any file below changes.
const NAME = 'talub-pleng-12';
const FILES = ['./', 'style.css', 'lib.js', 'zip.js', 'app.js', 'mp3-worker.js', 'lame.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil((async () => {
  await (await caches.open(NAME)).addAll(FILES.map(f => new Request(f, { cache: 'reload' })));
  await self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil((async () => {
  // Other sites share this address, so only this app's old copies are removed.
  for (const k of await caches.keys()) if (k.startsWith('talub-pleng-') && k !== NAME) await caches.delete(k);
  await self.clients.claim();
})()));
// Files and links shared to the app on Android arrive as a form. Keep them until the page picks them up.
async function shared(request) {
  try {
    const form = await request.formData(), box = await caches.open('talub-inbox'); let i = 0;
    for (const f of form.getAll('files')) if (f instanceof File) await box.put(`inbox/${i++}`, new Response(f, { headers: { 'content-type': f.type, 'x-name': encodeURIComponent(f.name || 'song') } }));
    const words = ['title', 'text', 'url'].map(k => form.get(k)).filter(x => typeof x === 'string').join(' ');
    if (!i) await box.put('inbox/words', new Response(words));
  } catch (e) { console.error(e); }
  return Response.redirect('./?shared', 303);
}
self.addEventListener('fetch', e => {
  if (e.request.method === 'POST' && e.request.url === new URL('share', self.registration.scope).href) return e.respondWith(shared(e.request));
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith((async () => {
    const c = await caches.open(NAME);
    return await c.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreSearch: true }) || fetch(e.request);
  })());
});
