import { DOWNLOAD_PREFIX, MEDIA_PREFIX } from './protocol'

declare const self: ServiceWorkerGlobalScope

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith(DOWNLOAD_PREFIX) || url.pathname.startsWith(MEDIA_PREFIX)) {
    event.respondWith(new Response(null, { status: 404 }))
  }
})
