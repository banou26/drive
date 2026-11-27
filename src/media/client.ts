import type { MediaTools, Reply, Request } from './tools'

type Waiting = { resolve: (value: unknown) => void, reject: (error: unknown) => void }

type Ask = Request extends infer R ? R extends { op: 'cancel' } ? never : Omit<R, 'id'> : never

/** The media tools on one module worker, started on first use and again after `close`. */
export const createMediaWorker = (): MediaTools => {
  const waiting = new Map<number, Waiting>()
  let worker: Worker | null = null
  let next = 0

  const failAll = (error: unknown) => {
    for (const each of waiting.values()) each.reject(error)
    waiting.clear()
  }

  const start = (): Worker => {
    if (worker) return worker
    const made = new Worker(new URL('./media-worker.ts', import.meta.url), { type: 'module' })
    made.addEventListener('message', (event: MessageEvent<Reply>) => {
      const reply = event.data
      const each = waiting.get(reply.id)
      waiting.delete(reply.id)
      if ('error' in reply) each?.reject(new Error(reply.error))
      else each?.resolve(reply.value)
    })
    made.addEventListener('error', event => {
      event.preventDefault()
      made.terminate()
      if (worker === made) worker = null
      failAll(new Error('The media worker stopped.'))
    })
    worker = made
    return made
  }

  const call = <T>(ask: Ask, signal?: AbortSignal) => new Promise<T>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const id = ++next
    const target = start()
    const abort = () => {
      waiting.delete(id)
      target.postMessage({ id, op: 'cancel' } satisfies Request)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', abort, { once: true })
    const done = () => signal?.removeEventListener('abort', abort)
    waiting.set(id, {
      resolve: value => {
        done()
        resolve(value as T)
      },
      reject: error => {
        done()
        reject(error)
      },
    })
    target.postMessage({ ...ask, id } as Request)
  })

  return {
    hash: (file, signal) => call({ op: 'hash', file }, signal),
    describe: (file, modifiedAt, deviceZone, signal) => call({ op: 'describe', file, modifiedAt, deviceZone }, signal),
    thumb: (file, signal) => call({ op: 'thumb', file }, signal),
    shrink: (file, edge = 160, quality = 0.6, signal) => call({ op: 'shrink', file, edge, quality }, signal),
    picture: (file, signal) => call({ op: 'picture', file }, signal),
    close: () => {
      worker?.terminate()
      worker = null
      failAll(new Error('The media tools are closed.'))
    },
  }
}
