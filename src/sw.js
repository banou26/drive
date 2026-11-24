const PREFIX = new URL('/__drive-stream/', self.location.href).href

const live = new Map()

// Replaced at build time by scripts/build-sw.mjs.
const MODE = 'dev'    // @stamp:mode
const BUILD = 'dev'   // @stamp:build
const MANIFEST = []   // @stamp:manifest

const CACHE = 'drive-assets-' + BUILD
const ACTIVE = 'drive-active'
const HASHED = /^\/assets\/[A-Za-z0-9_.$-]+-[A-Za-z0-9_-]{8}\.(?:js|css)$/

const isAsset = (response, path) => {
  if (!response.ok) return false
  const type = (response.headers.get('content-type') || '').toLowerCase()
  if (path.endsWith('.css')) return type.includes('css')
  return type.includes('javascript')
}

self.addEventListener('install', (event) => {
  if (MODE === 'purge') {
    event.waitUntil(
      caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('drive-')).map((k) => caches.delete(k)))),
    )
    return
  }
  if (MODE === 'dev' || MANIFEST.length === 0) return
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE)
    const missing = []
    for (const [path] of MANIFEST) {
      const existing = await caches.match(path)
      if (existing) await cache.put(path, existing.clone())
      else missing.push(path)
    }
    if (missing.length === 0) return
    const answers = await Promise.all(missing.map(async (path) => [path, await fetch(path)]))
    for (const [path, response] of answers) {
      if (!isAsset(response, path)) throw new Error('unexpected asset content type for ' + path)
    }
    await Promise.all(answers.map(([path, response]) => cache.put(path, response)))
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    if (MODE !== 'purge') {
      const record = await caches.open(ACTIVE)
      const previous = await record.match('/').then((r) => r ? r.text() : null)
      for (const key of await caches.keys()) {
        if (key.startsWith('drive-assets-') && key !== CACHE && key !== previous) await caches.delete(key)
      }
      await record.put('/', new Response(CACHE))
    }
    await self.clients.claim()
  })())
})

const SILENT_MINUTES = 11
const IDLE_STREAM_MS = 30_000

self.addEventListener('message', (event) => {
  const data = event.data
  if (!data) return
  if (data.type === 'stream-open') {
    const port = event.ports[0]
    if (!port) return
    const idle = setTimeout(() => {
      const cur = live.get(data.id)
      if (!cur || cur.started) return
      live.delete(data.id)
      try { cur.port.close() } catch {}
    }, IDLE_STREAM_MS)
    live.set(data.id, {
      name: data.name,
      size: data.size,
      port,
      resolvePull: null,
      silent: 0,
      started: false,
      idle,
    })
    port.postMessage({ type: 'stream-ready' })
    return
  }
  if (data.type === 'stream-abort') {
    const cur = live.get(data.id)
    if (cur && !cur.started) {
      clearTimeout(cur.idle)
      live.delete(data.id)
      try { cur.port.close() } catch {}
    }
    return
  }
  if (data.type === 'ping' && live.has(data.id) && event.source) {
    live.get(data.id).silent = 0
    event.source.postMessage({ type: 'pong', id: data.id })
    return
  }
  if (data.type === 'take-over') self.skipWaiting()
  if (data.type === 'which-build' && event.source) {
    event.source.postMessage({ type: 'build', build: BUILD, mode: MODE })
  }
})

// Chromium and Firefox fail saves around 244 to 250 UTF-8 bytes due to temporary filesystem prefixes.
const MAX_NAME_BYTES = 200
const utf8Bytes = (text) => new TextEncoder().encode(text).length
const fitName = (name) => {
  if (utf8Bytes(name) <= MAX_NAME_BYTES) return name
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 && name.length - dot <= 10 ? name.slice(dot) : ''
  let stem = ''
  for (const char of name.slice(0, name.length - extension.length)) {
    if (utf8Bytes(stem + char + extension) > MAX_NAME_BYTES) break
    stem += char
  }
  return stem + extension
}

const disposition = (asked) => {
  const name = fitName(String(asked || 'download'))
  const safe = name.replace(/[^\x20-\x7e]|["\\]/g, '_')
  return `attachment; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

self.addEventListener('fetch', (event) => {
  const url = event.request.url

  if (MODE !== 'purge' && MODE !== 'dev' && event.request.method === 'GET' && !url.startsWith(PREFIX)) {
    const parsed = new URL(url)
    if (parsed.origin === self.location.origin && HASHED.test(parsed.pathname)) {
      event.respondWith((async () => {
        const hit = await caches.match(parsed.pathname)
        if (hit) return hit
        const fresh = await fetch(event.request)
        if (isAsset(fresh, parsed.pathname)) await (await caches.open(CACHE)).put(parsed.pathname, fresh.clone())
        return fresh
      })())
      return
    }
  }

  if (!url.startsWith(PREFIX)) return

  const id = url.slice(PREFIX.length).split('/')[0]
  const entry = live.get(id)
  if (!entry) {
    event.respondWith(new Response('Unknown download', { status: 404 }))
    return
  }
  entry.started = true
  clearTimeout(entry.idle)

  let headers
  try {
    headers = new Headers({
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': disposition(entry.name),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'no-store',
    })
  } catch {
    live.delete(id)
    entry.port.postMessage({ type: 'error' })
    event.respondWith(new Response('Download failed', { status: 500 }))
    return
  }
  if (entry.size > 0) headers.set('Content-Length', String(entry.size))

  const finish = () => {
    if (entry.done) return
    entry.done = true
    clearTimeout(entry.idle)
    clearInterval(entry.watch)
    live.delete(id)
    const resolve = entry.resolvePull
    entry.resolvePull = null
    if (resolve) resolve()
  }

  const body = new ReadableStream({
    start(controller) {
      entry.watch = setInterval(() => {
        if (++entry.silent <= SILENT_MINUTES) return
        controller.error(new Error('the page is gone'))
        entry.port.postMessage({ type: 'error' })
        finish()
      }, 60_000)
      entry.port.onmessage = (e) => {
        const msg = e.data
        if (!msg || entry.done) return
        if (msg.type === 'chunk') {
          controller.enqueue(msg.data)
          const resolve = entry.resolvePull
          entry.resolvePull = null
          if (resolve) resolve()
          return
        }
        if (msg.type === 'end') {
          controller.close()
          finish()
          return
        }
        if (msg.type === 'abort') {
          controller.error(new Error(msg.reason || 'aborted'))
          finish()
        }
      }
    },
    pull() {
      return new Promise((resolve) => {
        entry.resolvePull = resolve
        entry.port.postMessage({ type: 'pull' })
      })
    },
    cancel(reason) {
      entry.port.postMessage({ type: 'cancel', reason: String(reason) })
      finish()
    },
  })

  event.respondWith(new Response(body, { headers }))
})
