import type { Platform, StoredBlob } from './port'

import * as account from '@fkn/lib/account'
import { fetch as cloudFetch } from '@fkn/lib/cloud/fetch'
import * as cloudFs from '@fkn/lib/cloud/fs'
import * as storage from '@fkn/lib/storage'

import { classify } from './errors'
import { errorCode, platformError } from './port'

export const translate = <T>(promise: Promise<T>): Promise<T> =>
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

/** The part of the platform that keeps files, which the npm package runs on by itself. */
export type FilesPlatform = Pick<Platform, 'account' | 'files' | 'objects' | 'relay'>

export const createFknFiles = (): FilesPlatform => ({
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
})
