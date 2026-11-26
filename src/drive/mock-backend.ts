import { decodeBackendsConfig, isBackendsCodecError } from './backends-codec'
import { decodeIndex, INDEX_PATH, isIndexCodecError } from './index-codec'
import { CDN_BASE, extractObjectId } from './share-codec'
import type {
  AccountProfile,
  BackendsReadResult,
  DriveBackend,
  IndexReadResult,
  PutObjectInput,
  QuotaInfo,
  StoredObjectInfo,
  StoredReadable,
} from './types'

type StoredRecord = {
  id: string
  url: string
  key: string
  size: number
  status: 'uploading' | 'ready'
  created: number
  bytes: number[]
}

type PersistedMockState = {
  signedIn: boolean
  profile: AccountProfile
  retired: boolean
  locked: boolean
  limitBytes: number
  index: { bytes: number[], updatedAt: string } | null
  backends: number[] | null
  objects: Record<string, StoredRecord>
}

export type MockBackendControls = {
  backend: DriveBackend
  setSignedIn: (signedIn: boolean, switched?: boolean) => void
  setRetired: (retired: boolean) => void
  setLocked: (locked: boolean) => void
  setQuotaLimit: (limitBytes: number) => void
  setRelayFetch: (fn: ((input: string, init?: RequestInit) => Promise<Response>) | undefined) => void
  seedOrphan: (sizeBytes?: number, ageMs?: number) => Promise<StoredObjectInfo>
  getRawObjectBytes: (url: string) => Promise<Uint8Array | null>
  reset: () => Promise<void>
}

const DEFAULT_LIMIT = 1_000_000_000
const IDB_NAME = 'drive-mock-db'
const IDB_STORE = 'state'
const IDB_KEY = 'singleton'

const makeDefaultState = (): PersistedMockState => ({
  signedIn: true,
  profile: { name: 'banou', image: null, premium: false, premiumUntil: null },
  retired: false,
  locked: false,
  limitBytes: DEFAULT_LIMIT,
  index: null,
  backends: null,
  objects: {},
})

const randomBase64UrlKey = (): string => {
  const raw = new Uint8Array(32)
  crypto.getRandomValues(raw)
  let binary = ''
  for (let i = 0; i < raw.length; i++) binary += String.fromCharCode(raw[i] ?? 0)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

const storageError = (code: string, message: string): Error =>
  Object.assign(new Error(message), { code })

const makeReadable = (bytes: Uint8Array, signal?: AbortSignal): StoredReadable => ({
  size: bytes.byteLength,
  stream: () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        if (signal?.aborted) {
          controller.error(signal.reason)
          return
        }
        const chunkSize = 64 * 1024
        for (let off = 0; off < bytes.byteLength; off += chunkSize) {
          controller.enqueue(bytes.slice(off, off + chunkSize))
        }
        controller.close()
      },
    }),
  arrayBuffer: async () => {
    if (signal?.aborted) throw signal.reason
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return copy.buffer
  },
  slice: (start = 0, end = bytes.byteLength) => {
    const len = bytes.byteLength
    const s = start < 0 ? Math.max(0, len + start) : Math.min(len, start)
    const e = end < 0 ? Math.max(0, len + end) : Math.min(len, end)
    return makeReadable(bytes.slice(s, Math.max(s, e)), signal)
  },
})

const openIdb = (): Promise<IDBDatabase | null> => {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    const req = indexedDB.open(IDB_NAME, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => resolve(null)
  })
}

const loadIdbState = async (): Promise<PersistedMockState | null> => {
  const db = await openIdb()
  if (!db) return null
  return new Promise((resolve) => {
    const tx = db.transaction(IDB_STORE, 'readonly')
    const req = tx.objectStore(IDB_STORE).get(IDB_KEY)
    req.onsuccess = () => resolve((req.result as PersistedMockState | undefined) ?? null)
    req.onerror = () => resolve(null)
  })
}

const saveIdbState = async (state: PersistedMockState): Promise<void> => {
  const db = await openIdb()
  if (!db) return
  await new Promise<void>((resolve) => {
    const tx = db.transaction(IDB_STORE, 'readwrite')
    tx.objectStore(IDB_STORE).put(state, IDB_KEY)
    tx.oncomplete = () => resolve()
    tx.onerror = () => resolve()
  })
}

export const createMockBackendWithControls = (
  options: { persist?: boolean, initialSignedIn?: boolean, exposeGlobal?: boolean } = {},
): MockBackendControls => {
  const persist = options.persist ?? false
  let state = makeDefaultState()
  if (options.initialSignedIn !== undefined) state.signedIn = options.initialSignedIn

  const readyPromise: Promise<void> = persist
    ? loadIdbState().then((loaded) => {
        if (loaded) state = loaded
        else if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('signedOut') === '1') {
          state.signedIn = false
        }
      })
    : Promise.resolve()

  const listeners = new Set<(switched: boolean) => void>()

  const save = async (): Promise<void> => {
    if (persist) await saveIdbState(state)
  }

  const notify = (switched: boolean) => {
    for (const cb of listeners) cb(switched)
  }

  let seq = 1
  let customRelayFetch: ((input: string, init?: RequestInit) => Promise<Response>) | undefined

  const backend: DriveBackend = {
    accountInfo: async () => {
      await readyPromise
      return state.signedIn ? { ...state.profile } : null
    },

    login: async () => {
      await readyPromise
      state.signedIn = true
      await save()
      notify(false)
      return true
    },

    logout: async () => {
      await readyPromise
      state.signedIn = false
      await save()
      notify(true)
    },

    onAccountChange: async (callback) => {
      listeners.add(callback)
      return () => { listeners.delete(callback) }
    },

    readIndex: async (): Promise<IndexReadResult> => {
      await readyPromise
      if (!state.signedIn) return { status: 'unreachable', message: 'Not signed in' }
      if (state.locked) return { status: 'locked' }
      if (state.retired) {
        return {
          status: 'retired',
          message: 'fkn:e2e-stale-epoch: this file is encrypted under a previous key you reset',
        }
      }
      if (!state.index) return { status: 'missing' }
      try {
        const index = decodeIndex(new Uint8Array(state.index.bytes))
        return { status: 'ok', index, updatedAt: state.index.updatedAt }
      } catch (error) {
        if (isIndexCodecError(error)) return { status: 'corrupt', message: error.message }
        return { status: 'corrupt', message: 'Corrupt index' }
      }
    },

    writeIndex: async (bytes, ifUpdatedAt) => {
      await readyPromise
      if (!state.signedIn) throw storageError('denied', 'Not signed in')
      if (state.locked) throw storageError('locked', 'fkn:e2e-locked')
      if (ifUpdatedAt !== undefined && state.index && state.index.updatedAt !== ifUpdatedAt) {
        throw storageError('FKN_STORAGE_CONFLICT', 'Concurrent update, retry')
      }
      const updatedAt = new Date(Date.now() + seq++).toISOString()
      state.index = { bytes: Array.from(bytes), updatedAt }
      await save()
      return { updatedAt }
    },

    removeIndex: async () => {
      await readyPromise
      state.index = null
      state.retired = false
      await save()
    },

    readBackendsConfig: async (): Promise<BackendsReadResult> => {
      await readyPromise
      if (!state.signedIn) return { status: 'unreachable', message: 'Not signed in' }
      if (state.locked) return { status: 'locked' }
      if (state.retired) {
        return {
          status: 'retired',
          message: 'fkn:e2e-stale-epoch: this file is encrypted under a previous key you reset',
        }
      }
      if (!state.backends) return { status: 'missing' }
      try {
        return { status: 'ok', config: decodeBackendsConfig(new Uint8Array(state.backends)) }
      } catch (error) {
        if (isBackendsCodecError(error)) return { status: 'corrupt', message: error.message }
        return { status: 'corrupt', message: 'Corrupt backends config' }
      }
    },

    writeBackendsConfig: async (bytes) => {
      await readyPromise
      if (!state.signedIn) throw storageError('denied', 'Not signed in')
      if (state.locked) throw storageError('locked', 'fkn:e2e-locked')
      state.backends = Array.from(bytes)
      await save()
    },

    removeBackendsConfig: async () => {
      await readyPromise
      state.backends = null
      await save()
    },

    relayFetch: (input, init) => {
      if (!customRelayFetch) return Promise.reject(new TypeError('Mock relayFetch not configured'))
      return customRelayFetch(input, init)
    },

    quota: async (): Promise<QuotaInfo | null> => {
      await readyPromise
      if (!state.signedIn) return null
      let usedBytes = state.index ? state.index.bytes.length : 0
      for (const obj of Object.values(state.objects)) usedBytes += obj.size
      return {
        usedBytes,
        limitBytes: state.limitBytes,
        remaining: Math.max(0, state.limitBytes - usedBytes),
        objects: Object.keys(state.objects).length + (state.index ? 1 : 0),
        maxObjects: 10_000,
      }
    },

    putObject: async (data: PutObjectInput, opts) => {
      await readyPromise
      if (!state.signedIn) throw storageError('denied', 'storage: storing needs an account')
      if (opts?.signal?.aborted) throw opts.signal.reason
      const usedNow = Object.values(state.objects).reduce((n, o) => n + o.size, state.index?.bytes.length ?? 0)
      if (usedNow + data.size > state.limitBytes) {
        throw storageError('quota', 'storage: storage quota exceeded')
      }
      if (Object.keys(state.objects).length >= 10_000) {
        throw storageError('too-many', 'storage: too many stored objects')
      }
      const key = opts?.key ?? randomBase64UrlKey()
      let buf: Uint8Array
      if (data instanceof Blob) {
        buf = new Uint8Array(await data.arrayBuffer())
      } else {
        const reader = data.stream.getReader()
        const parts: Uint8Array[] = []
        let total = 0
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (value && value.byteLength > 0) {
            parts.push(value)
            total += value.byteLength
          }
        }
        buf = new Uint8Array(total)
        let offset = 0
        for (const part of parts) {
          buf.set(part, offset)
          offset += part.byteLength
        }
      }
      if (opts?.signal?.aborted) throw opts.signal.reason
      opts?.onProgress?.({ loaded: buf.byteLength, total: buf.byteLength })
      const id = crypto.randomUUID()
      const url = `${CDN_BASE}/${id}`
      const created = Date.now()
      state.objects[url] = { id, url, key, size: buf.byteLength, status: 'ready', created, bytes: Array.from(buf) }
      await save()
      return { url, key, size: buf.byteLength, status: 'ready', created }
    },

    getObject: async (url, key, opts) => {
      await readyPromise
      if (opts?.signal?.aborted) throw opts.signal.reason
      if (!extractObjectId(url)) throw storageError('invalid', 'storage: the url does not name a stored object')
      const record = state.objects[url]
      if (!record) throw storageError('not-found', 'storage: no object at this url')
      if (record.key !== key) throw storageError('integrity', 'storage: the object does not match its key')
      return makeReadable(new Uint8Array(record.bytes), opts?.signal)
    },

    listObjects: async () => {
      await readyPromise
      if (!state.signedIn) throw storageError('denied', 'storage: storing needs an account')
      return Object.values(state.objects)
        .map(({ url, size, status, created }) => ({ url, size, status, created }))
        .sort((a, b) => b.created - a.created)
    },

    deleteObject: async (url) => {
      await readyPromise
      if (!state.signedIn) throw storageError('denied', 'storage: storing needs an account')
      delete state.objects[url]
      await save()
    },

    storageAvailable: async () => {
      await readyPromise
      return state.signedIn
    },
  }

  const controls: MockBackendControls = {
    backend,
    setSignedIn: (signedIn, switched = true) => {
      state.signedIn = signedIn
      void save()
      notify(switched)
    },
    setRetired: (retired) => {
      state.retired = retired
      void save()
    },
    setLocked: (locked) => {
      state.locked = locked
      void save()
    },
    setQuotaLimit: (limitBytes) => {
      state.limitBytes = limitBytes
      void save()
    },
    setRelayFetch: (fn) => {
      customRelayFetch = fn
    },
    seedOrphan: async (sizeBytes = 64, ageMs = 90_000_000) => {
      await readyPromise
      const id = crypto.randomUUID()
      const url = `${CDN_BASE}/${id}`
      const created = Date.now() - ageMs
      const record: StoredRecord = {
        id,
        url,
        key: randomBase64UrlKey(),
        size: sizeBytes,
        status: 'ready',
        created,
        bytes: new Array(sizeBytes).fill(7),
      }
      state.objects[url] = record
      await save()
      return { url, size: sizeBytes, status: 'ready', created }
    },
    getRawObjectBytes: async (url) => {
      await readyPromise
      const rec = state.objects[url]
      return rec ? new Uint8Array(rec.bytes) : null
    },
    reset: async () => {
      state = makeDefaultState()
      await save()
      notify(true)
    },
  }

  if (options.exposeGlobal && typeof globalThis !== 'undefined') {
    ;(globalThis as Record<string, unknown>).__driveMock = controls
    void INDEX_PATH
  }

  return controls
}

export const createMockBackend = (
  options: { persist?: boolean, initialSignedIn?: boolean, exposeGlobal?: boolean } = {},
): DriveBackend => createMockBackendWithControls(options).backend
