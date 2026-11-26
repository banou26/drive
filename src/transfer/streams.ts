import type { FromWorker, ToWorker } from '../sw/protocol'

import { DOWNLOAD_PREFIX } from '../sw/protocol'
import { serve } from './serve'

export type DownloadSource = { size: number | null, read: (signal: AbortSignal) => ReadableStream<Uint8Array> }

/** `no-worker`: no service worker controls the page, so the UI asks for a reload. */
export type DownloadErrorCode = 'no-worker' | 'cancelled' | 'failed'

export type DownloadError = Error & { code: DownloadErrorCode }

export const isDownloadError = (error: unknown): error is DownloadError =>
  error instanceof Error && ['no-worker', 'cancelled', 'failed'].includes((error as { code?: unknown }).code as string)

export const downloadError = (code: DownloadErrorCode, message: string): DownloadError =>
  Object.assign(new Error(message), { code })

export type WorkerPort = { postMessage: (message: ToWorker, transfer: Transferable[]) => void }

/** How a page reaches its worker and starts the request; `start` answers the teardown to run once the body ended. */
export type DownloadHost = {
  worker: () => Promise<WorkerPort | null>
  start: (url: string) => () => void
}

export const PING_MS = 10_000
export const READY_MS = 5_000
const START_MS = 30_000
// Keeps the hidden iframe alive long enough after `end` for the browser to commit tiny downloads.
const FRAME_GRACE_MS = 10_000

/** Streams `source` to the person's disk as `name`, through the service worker, one chunk per `pull`. */
export const downloadWith = (host: DownloadHost) => async (name: string, source: DownloadSource): Promise<void> => {
  const worker = await host.worker()
  if (!worker) throw downloadError('no-worker', 'Reload the page to download.')
  const token = crypto.randomUUID()
  const { port1: port, port2 } = new MessageChannel()
  const serving = serve(port, (_start, _end, signal) => source.read(signal))
  return new Promise<void>((resolve, reject) => {
    let stop: (() => void) | null = null
    let settled = false

    const finish = (error?: DownloadError) => {
      if (settled) return
      settled = true
      clearInterval(ping)
      clearTimeout(timer)
      port.onmessage = null
      port.close()
      stop?.()
      if (!error) return resolve()
      worker.postMessage({ type: 'close', token }, [])
      serving.close(error)
      reject(error)
    }

    port.onmessage = (event: MessageEvent<FromWorker>) => {
      const message = event.data
      if (message.type === 'ready') {
        clearTimeout(timer)
        timer = setTimeout(() => finish(downloadError('failed', 'The download did not start.')), START_MS)
        stop = host.start(`${DOWNLOAD_PREFIX}${token}/${encodeURIComponent(name)}`)
      } else if (message.type === 'read') {
        clearTimeout(timer)
        serving.read(message.id, 0, null)
      } else if (message.type === 'pull') {
        void serving.pull(message.id).then(sent => {
          if (sent === 'end') finish()
          else if (sent === 'error') finish(downloadError('failed', 'The file could not be read.'))
        })
      } else {
        finish(downloadError('cancelled', 'The download was cancelled.'))
      }
    }

    let timer = setTimeout(() => finish(downloadError('no-worker', 'Reload the page to download.')), READY_MS)
    const ping = setInterval(() => worker.postMessage({ type: 'ping' }, []), PING_MS)
    worker.postMessage({ type: 'open', token, route: 'dl', name, size: source.size }, [port2])
  })
}

const controller = (): Promise<WorkerPort | null> => {
  const container = globalThis.navigator?.serviceWorker
  if (!container) return Promise.resolve(null)
  if (container.controller) return Promise.resolve(container.controller)
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer)
      container.removeEventListener('controllerchange', done)
      resolve(container.controller)
    }
    const timer = setTimeout(done, READY_MS)
    container.addEventListener('controllerchange', done)
  })
}

const frame = (url: string) => {
  const element = document.createElement('iframe')
  element.hidden = true
  // WebKit requires allow-scripts + allow-same-origin for a sandboxed iframe load to reach the SW.
  element.setAttribute('sandbox', 'allow-downloads allow-same-origin allow-scripts')
  element.src = url
  document.body.appendChild(element)
  return () => {
    setTimeout(() => element.remove(), FRAME_GRACE_MS)
  }
}

export const pageHost: DownloadHost = { worker: controller, start: frame }

export const download = (name: string, source: DownloadSource): Promise<void> => downloadWith(pageHost)(name, source)
