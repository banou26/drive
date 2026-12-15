import type { ToWorker } from './protocol'

import { createStreams } from './streams'

declare const self: ServiceWorkerGlobalScope

const streams = createStreams({
  post: (clientId, message) => {
    void self.clients.get(clientId).then(client => client?.postMessage(message), () => {})
  },
})

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('message', event => {
  const source = event.source
  const message = event.data as ToWorker
  if (message?.type === 'claim') event.waitUntil(self.clients.claim())
  else streams.handle(message, event.ports[0], source && 'id' in source ? source.id : undefined)
})

self.addEventListener('fetch', event => {
  const { request } = event
  if (new URL(request.url).origin !== self.location.origin) return
  const response = streams.respond({
    url: request.url,
    range: request.headers.get('range'),
    clientId: event.clientId || event.resultingClientId,
    destination: request.destination,
  })
  if (response) event.respondWith(response)
})
