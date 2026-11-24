import { STREAM_PREFIX } from '../stream-guard'

const READY_MS = 3_000
const FIRST_PULL_MS = 15_000
const PING_MS = 10_000
const MISSED_PONGS = 3
// Keeps the hidden iframe alive long enough after `end` for the browser to commit tiny downloads.
const CLOSE_GRACE_MS = 10_000

export type Sink = {
  write: (chunk: Uint8Array) => Promise<void>
  close: () => Promise<void>
  abort: () => Promise<void>
}

const openDownloadFrame = (url: string): HTMLIFrameElement => {
  const frame = document.createElement('iframe')
  frame.hidden = true
  // WebKit requires allow-scripts + allow-same-origin for a sandboxed iframe load to reach the SW.
  frame.setAttribute('sandbox', 'allow-downloads allow-same-origin allow-scripts')
  frame.src = url
  document.body.appendChild(frame)
  return frame
}

const aborted = (message: string) => {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T | null> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms)
    promise.then((v) => { clearTimeout(timer); resolve(v) }, () => { clearTimeout(timer); resolve(null) })
  })

const detachable = (chunk: Uint8Array) =>
  chunk.byteOffset === 0 && chunk.byteLength === chunk.buffer.byteLength

export const openStreamSink = async (name: string, size = 0): Promise<Sink | null> => {
  if (typeof navigator === 'undefined' || !navigator.serviceWorker) return null

  const registration = await withTimeout(navigator.serviceWorker.ready, READY_MS)
  const worker = registration?.active
  if (!worker || !navigator.serviceWorker.controller) return null

  const id = crypto.randomUUID()
  const channel = new MessageChannel()
  const port = channel.port1

  let credits = 0
  let failure: Error | null = null
  let wake: (() => void) | null = null
  const changed = () => new Promise<void>((resolve) => { wake = resolve })
  const notify = () => { const w = wake; wake = null; w?.() }
  const fail = (error: Error) => { failure ??= error; notify() }

  let registered = () => {}
  const opened = new Promise<true>((resolve) => { registered = () => resolve(true) })

  const ready = new Promise<void>((resolve) => {
    let first = true
    port.onmessage = (event) => {
      const msg = event.data
      if (!msg) return
      if (msg.type === 'stream-ready') { registered(); return }
      if (msg.type === 'pull') {
        credits++
        if (first) { first = false; resolve() }
        notify()
        return
      }
      if (msg.type === 'cancel') fail(aborted('The download was cancelled'))
      if (msg.type === 'error') { fail(new Error('The download was interrupted')); resolve() }
    }
  })

  worker.postMessage({ type: 'stream-open', id, name, size }, [channel.port2])
  if (!await withTimeout(opened, READY_MS)) {
    try { worker.postMessage({ type: 'stream-abort', id }) } catch {}
    port.onmessage = null
    port.close()
    return null
  }

  const frame = openDownloadFrame(STREAM_PREFIX + id + '/' + encodeURIComponent(name))

  let missed = 0
  let ended = false
  const heartbeat = setInterval(() => {
    if (ended) return
    if (++missed > MISSED_PONGS) fail(new Error('The download was interrupted'))
    else worker.postMessage({ type: 'ping', id })
  }, PING_MS)

  const onWorkerMessage = (event: MessageEvent) => {
    if (event.data?.type === 'pong' && event.data.id === id) missed = 0
  }
  navigator.serviceWorker.addEventListener('message', onWorkerMessage)

  const teardown = () => {
    clearInterval(heartbeat)
    navigator.serviceWorker.removeEventListener('message', onWorkerMessage)
    window.removeEventListener('pagehide', onPageHide)
    port.onmessage = null
    port.close()
    frame.remove()
  }

  const abort = () => {
    try { worker.postMessage({ type: 'stream-abort', id }) } catch {}
    try { port.postMessage({ type: 'abort', reason: 'cancelled' }) } catch {}
    teardown()
  }

  const onPageHide = (event: PageTransitionEvent) => { if (!event.persisted) abort() }
  window.addEventListener('pagehide', onPageHide)

  const started = await Promise.race([
    ready.then(() => true),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), FIRST_PULL_MS)),
  ])
  if (failure) { abort(); throw failure }
  if (!started) { abort(); return null }

  return {
    write: async (chunk) => {
      while (credits <= 0 && !failure) await changed()
      if (failure) throw failure
      credits--
      const owned = detachable(chunk)
      const data = owned ? chunk : chunk.slice()
      port.postMessage({ type: 'chunk', data }, [data.buffer])
    },
    close: async () => {
      if (failure) { teardown(); throw failure }
      ended = true
      port.postMessage({ type: 'end' })
      setTimeout(teardown, CLOSE_GRACE_MS)
    },
    abort: async () => abort(),
  }
}
