// The gateway embeds the exact build paths. Never intercept navigation, credentials or /api/.
const assets = new Set(self.livecraftAssets)
const cacheName = 'pi-livecraft-assets-v1'

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(self.livecraftEntry)))
})

self.addEventListener('message', event => {
  if (event.data === 'apply-update') event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName)
    for (const request of await cache.keys()) {
      if (!assets.has(new URL(request.url).pathname)) await cache.delete(request)
    }
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (
    request.method !== 'GET' || request.mode === 'navigate' || url.origin !== self.location.origin
    || url.search || !assets.has(url.pathname)
  ) return

  event.respondWith((async () => {
    const cache = await caches.open(cacheName).catch(() => undefined)
    const cached = await cache?.match(request)
    if (cached) return cached
    const response = await fetch(request)
    if (cache && response.ok && !response.redirected) {
      await cache.put(request, response.clone()).catch(() => {})
    }
    return response
  })())
})
