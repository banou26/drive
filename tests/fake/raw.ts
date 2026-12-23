import type { RawStore } from '../../src/backends/raw'

import { rawError } from '../../src/backends/raw'
import { moveByCopy } from '../../src/backends/raw/move'
import { probe } from '../../src/backends/raw/probe'

const CHUNK = 65_536

/** A `RawStore` in memory that counts the bytes its reads deliver. `fail` makes every call reject with that code. */
export const createMemoryStore = () => {
  const objects = new Map<string, { bytes: Uint8Array, modified: number }>()
  const state = { served: 0, fail: null as null | Parameters<typeof rawError>[0] }
  const check = () => {
    if (state.fail) throw rawError(state.fail, `memory store: ${state.fail}`)
  }
  const store: Omit<RawStore, 'move' | 'test'> = {
    put: async (path, data, options = {}) => {
      check()
      if (options.createOnly && objects.has(path)) throw rawError('exists', `${path} exists`)
      const bytes = new Uint8Array(await new Response(data instanceof Blob ? data : data.stream).arrayBuffer())
      if (bytes.byteLength !== data.size) throw rawError('unavailable', 'the data is not its size')
      if (options.createOnly && objects.has(path)) throw rawError('exists', `${path} exists`)
      objects.set(path, { bytes, modified: Date.now() })
      options.onProgress?.(bytes.byteLength)
    },
    read: (path, start, end) => {
      let at = start
      return new ReadableStream({
        pull: controller => {
          check()
          const object = objects.get(path)
          if (!object) throw rawError('not-found', `${path} is gone`)
          const stop = Math.min(end, object.bytes.byteLength, at + CHUNK)
          if (at >= stop) return controller.close()
          controller.enqueue(object.bytes.slice(at, stop))
          state.served += stop - at
          at = stop
        },
      })
    },
    size: async path => {
      check()
      return objects.get(path)?.bytes.byteLength ?? null
    },
    remove: async path => {
      check()
      objects.delete(path)
    },
    copy: async (from, to, options = {}) => {
      check()
      const object = objects.get(from)
      if (!object) throw rawError('not-found', `${from} is gone`)
      if (options.createOnly && objects.has(to)) throw rawError('exists', `${to} exists`)
      objects.set(to, { bytes: object.bytes.slice(), modified: Date.now() })
    },
    list: async prefix => {
      check()
      const under = prefix ? `${prefix}/` : ''
      return [...objects].filter(([path]) => path.startsWith(under))
        .map(([path, object]) => ({ path, size: object.bytes.byteLength, modified: object.modified }))
    },
  }
  return { store: { ...store, move: moveByCopy(store), test: () => probe(store) } as RawStore, objects, state }
}
