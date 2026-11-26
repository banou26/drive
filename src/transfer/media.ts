import type { ByteSource } from '../backends/port'
import type { InlineType } from '../domain/sniff'
import type { FromWorker, Lost } from '../sw/protocol'
import type { Serving } from './serve'
import type { WorkerPort } from './streams'

import { MEDIA_PREFIX } from '../sw/protocol'
import { serve } from './serve'
import { downloadError, pageHost, PING_MS, READY_MS } from './streams'

export type Media = { url: string, close: () => void }

/** How a page reaches its worker, and hears what the worker posts to the window. */
export type MediaHost = {
  worker: () => Promise<WorkerPort | null>
  listen: (receive: (message: unknown) => void) => void
}

type Entry = { token: string, source: ByteSource, mime: InlineType, port: MessagePort | null, serving: Serving | null }

const isLost = (message: unknown): message is Lost =>
  (message as Lost | null)?.type === 'lost' && typeof (message as Lost).token === 'string'

/** Serves sources inline under `MEDIA_PREFIX`, and opens a token again when a restarted worker asks for it. */
export const mediaWith = (host: MediaHost) => {
  const open = new Map<string, Entry>()
  let worker: WorkerPort | null = null
  let ping: ReturnType<typeof setInterval> | undefined
  let listening = false

  const release = (entry: Entry) => {
    entry.serving?.close()
    entry.port?.close()
    entry.serving = null
    entry.port = null
  }

  const register = async (entry: Entry): Promise<void> => {
    worker = await host.worker()
    const target = worker
    if (!target || open.get(entry.token) !== entry) throw downloadError('no-worker', 'Reload the page to open this file.')
    release(entry)
    const { port1: port, port2 } = new MessageChannel()
    const serving = serve(port, (start, end, signal) => entry.source.read(start, end ?? entry.source.size, signal))
    entry.port = port
    entry.serving = serving
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(downloadError('no-worker', 'Reload the page to open this file.')), READY_MS)
      port.onmessage = (event: MessageEvent<FromWorker>) => {
        const message = event.data
        if (message.type === 'ready') {
          clearTimeout(timer)
          resolve()
        } else if (message.type === 'read') {
          serving.read(message.id, message.start, message.end)
        } else if (message.type === 'pull') {
          void serving.pull(message.id)
        } else {
          serving.cancel(message.id)
        }
      }
      target.postMessage({ type: 'open', token: entry.token, route: 'media', mime: entry.mime, size: entry.source.size }, [port2])
    })
  }

  const close = (entry: Entry) => {
    if (open.get(entry.token) !== entry) return
    open.delete(entry.token)
    release(entry)
    worker?.postMessage({ type: 'close', token: entry.token }, [])
    if (open.size === 0) clearInterval(ping)
  }

  const listen = () => {
    if (listening) return
    listening = true
    host.listen(message => {
      const entry = isLost(message) ? open.get(message.token) : undefined
      if (entry) void register(entry).catch(() => {})
    })
  }

  return async (source: ByteSource, mime: InlineType): Promise<Media> => {
    listen()
    const entry: Entry = { token: crypto.randomUUID(), source, mime, port: null, serving: null }
    open.set(entry.token, entry)
    if (open.size === 1) ping = setInterval(() => worker?.postMessage({ type: 'ping' }, []), PING_MS)
    try {
      await register(entry)
    } catch (error) {
      close(entry)
      throw error
    }
    return { url: `${MEDIA_PREFIX}${entry.token}`, close: () => close(entry) }
  }
}

const windowHost: MediaHost = {
  worker: pageHost.worker,
  listen: receive => {
    const container = globalThis.navigator?.serviceWorker
    container?.addEventListener('message', event => receive(event.data))
    container?.startMessages()
  },
}

let page: ReturnType<typeof mediaWith> | null = null

/** A url this page alone can load `source` from, inline as `mime`, with ranges, until `close`. */
export const openMedia = (source: ByteSource, mime: InlineType): Promise<Media> => (page ??= mediaWith(windowHost))(source, mime)
