/// <reference lib="webworker" />
// Offline cache. The build fills in the file list and a version made from their contents, so every release updates by itself.
declare const self: ServiceWorkerGlobalScope;
declare const __FILES__: string[];
declare const __VERSION__: string;

const CACHE = 'vv-' + __VERSION__;
const PAGE = './index.html';

/** Looks only in this release's own cache, so files from two releases never mix. */
const cached = async (r: Request | string) => (await caches.open(CACHE)).match(r);

self.addEventListener('install', (e) => {
  const fresh = __FILES__.map((f) => new Request(f, { cache: 'reload' }));
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(fresh))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  const cleanUp = async () => {
    for (const k of await caches.keys()) if (k.startsWith('vv-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  };
  e.waitUntil(cleanUp());
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  // The page comes from the network first, so updates arrive at once. Offline, it comes from the cache, together with
  // the scripts from the same release.
  if (request.mode === 'navigate') e.respondWith(fetch(request).catch(async () => (await cached(PAGE)) ?? Response.error()));
  else e.respondWith(cached(request).then((hit) => hit ?? fetch(request)));
});
export {};
