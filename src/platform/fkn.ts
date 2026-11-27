import type { Frame } from '@fkn/lib'
import type { AttachedPage, Platform, StoredBlob } from './port'

import { attachFrame, isExtensionExposed } from '@fkn/lib'
import * as account from '@fkn/lib/account'
import { fetch as cloudFetch } from '@fkn/lib/cloud/fetch'
import * as cloudFs from '@fkn/lib/cloud/fs'
import * as storage from '@fkn/lib/storage'

import { classify } from './errors'
import { errorCode, platformError } from './port'

const translate = <T>(promise: Promise<T>): Promise<T> =>
  promise.catch((error: unknown) => {
    throw platformError(classify(error), error instanceof Error ? error.message : String(error))
  })

const translateStream = (stream: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> => {
  const reader = stream.getReader()
  return new ReadableStream({
    pull: async controller => {
      const { done, value } = await translate(reader.read())
      if (done) controller.close()
      else controller.enqueue(value)
    },
    cancel: reason => reader.cancel(reason),
  })
}

const translateBlob = (blob: storage.StoredBlob): StoredBlob => ({
  size: blob.size,
  stream: () => translateStream(blob.stream()),
  arrayBuffer: () => translate(blob.arrayBuffer()),
  slice: (start, end) => translateBlob(blob.slice(start, end)),
})

const listening = (subscribe: (signal: AbortSignal) => void) => {
  const stop = new AbortController()
  subscribe(stop.signal)
  return () => stop.abort()
}

const pageOf = (frame: Frame, iframe: HTMLIFrameElement): AttachedPage => ({
  backend: frame.backend() === 'extension' ? 'extension' : 'cloud',
  goto: (url, timeout) => translate(frame.goto(url, timeout === undefined ? undefined : { timeout })),
  evaluate: <R, A>(run: ((arg: A) => R | Promise<R>) | string, arg?: A) => translate(frame.evaluate(run, arg)) as Promise<R>,
  post: (message, targetOrigin, transfer = []) => translate(frame.postMessage(message, targetOrigin, transfer)),
  onMessage: listener =>
    listening(signal => frame.on('message', ({ origin, data, ports }) => listener({ origin, data, ports }), { signal })),
  onDocument: listener => listening(signal => frame.on('document', () => listener(), { signal })),
  allow: async reason => {
    const grants = await translate(frame.requestPermissions([{ category: 'evaluation', reason }]))
    return grants.length > 0 && grants.every(grant => grant.allow)
  },
  close: () => iframe.remove(),
})

export const createFknPlatform = (): Platform => ({
  account: {
    info: () => translate(account.info()),
    login: () => translate(account.login()),
    logout: () => translate(account.logout()),
    onChange: callback => translate(account.onChange(callback)),
  },
  files: {
    list: async () =>
      (await translate(cloudFs.list())).map(({ path, size, updatedAt }) => ({ path, size, updatedAt })),
    read: async path => (await translate(cloudFs.readFileSealed(path))).data,
    write: (path, data) => translate(cloudFs.promises.writeFile(path, data, { contentType: 'application/octet-stream' })),
    remove: path =>
      translate(cloudFs.promises.unlink(path)).catch((error: unknown) => {
        if (errorCode(error) !== 'not-found') throw error
      }),
    quota: async () => {
      const { usedBytes, limitBytes, remaining } = await translate(cloudFs.quota())
      return { usedBytes, limitBytes, remaining }
    },
    unlock: () => translate(cloudFs.unlock()),
  },
  objects: {
    available: () => translate(storage.available()),
    put: (data, options) => translate(storage.put(data, options)),
    get: async (url, key, options) => translateBlob(await translate(storage.get(url, key, options))),
    list: options => translate(storage.list(options)),
    delete: url => translate(storage.delete(url)),
  },
  relay: {
    fetch: (url, init = {}) => translate(cloudFetch(url, { method: 'GET', headers: init.headers, signal: init.signal })),
  },
  frames: {
    extension: () => isExtensionExposed(),
    attach: async ({ iframe, domains, jar }) => pageOf(await translate(attachFrame({ iframe, domains, cookies: jar })), iframe),
    window: async ({ url, domains, jar }) => {
      const frame = await translate(attachFrame({ window: { url }, domains, cookies: jar }))
      return {
        closed: frame.closed,
        close: () => frame.close(),
        has: selector => translate(frame.locator(selector).exists()),
      }
    },
  },
})
