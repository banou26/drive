import type { RawError, RawStore } from '../raw'
import type { SiteSession } from './session'

import { rawError } from '../raw'
import { probe } from '../raw/probe'

const RAW_CODES: ReadonlySet<string> = new Set(['exists', 'not-found', 'denied', 'blocked', 'too-large', 'unavailable'])

const toRaw = (error: unknown): unknown => {
  if ((error as { name?: unknown } | null)?.name === 'AbortError') return error
  const code = (error as { code?: unknown } | null)?.code
  const message = error instanceof Error ? error.message : String(error)
  if (code === 'signed-out') return rawError('denied', message)
  return rawError(typeof code === 'string' && RAW_CODES.has(code) ? code as RawError['code'] : 'unavailable', message)
}

const guard = <T>(promise: Promise<T>): Promise<T> =>
  promise.catch((error: unknown) => {
    throw toRaw(error)
  })

const guardStream = (stream: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> => {
  const reader = stream.getReader()
  return new ReadableStream({
    pull: async controller => {
      const next = await guard(reader.read())
      if (next.done) controller.close()
      else controller.enqueue(next.value)
    },
    cancel: reason => reader.cancel(reason),
  })
}

/** A `RawStore` inside the service, through its page. A `signed-out` answer rejects `denied`. */
export const createSiteStore = (session: Pick<SiteSession, 'call' | 'read' | 'upload'>): RawStore => {
  const store: Omit<RawStore, 'test'> = {
    put: async (path, data, { createOnly, signal, onProgress } = {}) => {
      if (createOnly && await guard(session.call('size', [path])) !== null) throw rawError('exists', `${path} exists`)
      await guard(session.upload(path, data, { createOnly, signal, onProgress }))
    },
    read: (path, start, end, signal) => guardStream(session.read(path, start, end, signal)),
    size: path => guard(session.call('size', [path])),
    remove: path => guard(session.call('remove', [path])).then(() => {}),
    removeFile: (path, size, forGood) => guard(session.call('removeFile', [path, size, forGood])).then(() => {}),
    copy: (from, to, { createOnly = false } = {}) => guard(session.call('copy', [from, to, createOnly])).then(() => {}),
    move: (from, to, size) => guard(session.call('move', [from, to, size])).then(() => {}),
    moveFolder: (from, to) => guard(session.call('moveFolder', [from, to])).then(() => {}),
    list: prefix => guard(session.call('list', [prefix])),
  }
  return { ...store, test: () => probe(store) }
}

/** A store whose every operation rejects `code`, for a site backend this build cannot reach. */
export const createRefusingStore = (code: RawError['code'], message: string): RawStore => {
  const refuse = () => Promise.reject(rawError(code, message))
  return createSiteStore({
    call: refuse,
    upload: refuse,
    read: () => new ReadableStream({ start: controller => controller.error(rawError(code, message)) }),
  })
}
