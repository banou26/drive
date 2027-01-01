import type { Platform, PlatformErrorCode, PutOptions, StoredBlob } from '../../src/platform/port'
import type { FakeServer } from './server'

import { platformError } from '../../src/platform/port'
import { sealedSize } from './server'

export type Member = {
  [K in keyof Platform]: `${K}.${keyof Platform[K] & string}`
}[keyof Platform]

export type FakeDeviceState = { account: string | null, lastAccount: string | null, locked: boolean }

export type FakeDeviceOptions = {
  account: string | null
  lastAccount?: string | null
  locked?: boolean
  persist?: (state: FakeDeviceState) => Promise<void>
  /** `tests/fake/frames.ts` in node, `tests/fake/frames-browser.ts` in the test build; absent, every frame call rejects `unavailable`. */
  frames?: Platform['frames']
  /** Absent, nothing of another app starts. */
  packages?: Platform['packages']
  /** Absent, every share answers as a window closed with nothing sent. */
  social?: Platform['social']
}

const PART_BYTES = 16 * 1_048_576
const SYNTHETIC_CHUNK = 65_536
const MAX_OBJECT_BYTES = 167_772_160_000
const CDN = 'https://cdn.fkn.app/'
const URL_PATTERN = /^https:\/\/cdn\.fkn\.app\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const MESSAGES = {
  notConnected: 'storage: not connected',
  notFound: 'storage: no object at that path',
  locked: 'storage locked: connect the app again to open encrypted data',
  retired: 'fkn:e2e-stale-epoch: this file is encrypted under a previous key you reset',
  invalidPath: 'Invalid path',
  reservedPath: 'storage: reserved path',
  tooLarge: 'Object too large',
  fileCap: 'Object limit exceeded',
  quota: 'Storage quota exceeded',
  accountChanged: 'storage: the signed-in account changed, so this call was not made',
  notAFile: 'storage: the data is not a Blob or a ReadableStream',
  badSize: 'storage: a stream needs the size it will deliver, a whole number of bytes',
  shortStream: 'storage: the stream did not deliver the size it declared',
  objectTooLarge: 'storage: the file is too large to store',
  badKey: 'storage: the key is not 32 bytes base64url',
  badUrl: 'storage: the url does not name a stored object',
  badLimit: 'storage: the limit is out of range',
  badCursor: 'storage: the cursor is not one list answered',
  objectMissing: 'storage: no object at this url',
  integrity: 'storage: the object does not match its key',
  needsAccount: 'storage: storing needs an account',
  objectQuota: 'storage: storage quota exceeded',
  objectCap: 'storage: too many stored objects',
  rate: 'storage: too many objects stored this hour, try again later',
}

const fail = (code: PlatformErrorCode, message: string) => platformError(code, message)

const noFrames: Platform['frames'] = {
  extension: () => false,
  warm: () => {},
  attach: () => Promise.reject(fail('unavailable', 'frames: not in this fake')),
  signIn: () => Promise.resolve('unsupported'),
}

const toBase64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const isKey = (key: unknown): key is string => {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key)) return false
  const bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))
  return bytes.length === 32 && toBase64Url(bytes) === key
}

const pathProblem = (path: string): string | null => {
  if (path === '.fkn' || path.startsWith('.fkn/')) return MESSAGES.reservedPath
  const segments = path.split('/')
  const control = Array.from(path, char => char.charCodeAt(0)).some(code => code < 32 || code === 127)
  const badSegment = segments.some(segment => segment === '' || segment === '.' || segment === '..')
  return path.length > 1024 || segments.length > 64 || control || badSegment ? MESSAGES.invalidPath : null
}

const clamp = (index: number, size: number) => (index < 0 ? Math.max(size + index, 0) : Math.min(index, size))

const abortError = (signal: AbortSignal) => {
  const reason: unknown = signal.reason
  return fail('unavailable', reason instanceof Error ? reason.message : String(reason))
}

export const createFakePlatform = (server: FakeServer, options: FakeDeviceOptions) => {
  const device: FakeDeviceState = {
    account: options.account,
    lastAccount: options.lastAccount ?? options.account,
    locked: options.locked ?? false,
  }
  const listeners = new Set<(change: { switched: boolean }) => void>()
  const failures = new Map<Member, PlatformErrorCode>()
  const idleSaid: (boolean | undefined)[] = []
  const relay = { calls: [] as { url: string, headers: Record<string, string> }[], refused: false }
  const holds = new Map<Member, Promise<void>>()
  const waiting = new Map<Member, number>()

  const saveDevice = () => options.persist?.({ ...device }) ?? Promise.resolve()

  const setAccount = async (name: string | null) => {
    const switched = device.account !== name
    device.account = name
    if (name) device.lastAccount = name
    await saveDevice()
    for (const listener of listeners) listener({ switched })
  }

  const call = async <T>(member: Member, pinned: boolean, run: (account: string | null) => T | Promise<T>): Promise<T> => {
    const account = device.account
    const failure = failures.get(member)
    failures.delete(member)
    waiting.set(member, (waiting.get(member) ?? 0) + 1)
    await holds.get(member)
    waiting.set(member, (waiting.get(member) ?? 0) - 1)
    if (failure) throw fail(failure, `${member} failed`)
    if (pinned && device.account !== account) throw fail('account-changed', MESSAGES.accountChanged)
    return run(account)
  }

  const signedIn = (account: string | null): string => {
    if (!account) throw fail('not-connected', MESSAGES.notConnected)
    return account
  }

  const storing = (account: string | null): string => {
    if (!account) throw fail('denied', MESSAGES.needsAccount)
    return account
  }

  const checkPath = (path: string) => {
    const problem = pathProblem(path)
    if (problem) throw fail('invalid', problem)
  }

  const quota = (account: string) => {
    const usedBytes = server.usedBytes(account)
    const limitBytes = server.state.limits.quotaBytes
    return { usedBytes, limitBytes, remaining: Math.max(0, limitBytes - usedBytes) }
  }

  const readObject = (url: string, key: string, signal: AbortSignal | undefined, start: number, end: number) => {
    if (signal?.aborted) throw abortError(signal)
    const object = server.state.objects.get(url)
    if (!object || (!object.data && !object.synthetic) || object.status !== 'ready') throw fail('not-found', MESSAGES.objectMissing)
    if (object.key !== key) throw fail('integrity', MESSAGES.integrity)
    if (object.data) return object.data.slice(start, end)
    const { head } = object.synthetic!
    const bytes = new Uint8Array(end - start)
    for (let index = 0; index < bytes.length; index++) {
      const offset = start + index
      bytes[index] = offset < head.length ? head[offset]! : offset % 251
    }
    return bytes
  }

  const blob = (url: string, key: string, signal: AbortSignal | undefined, start: number, end: number): StoredBlob => ({
    size: end - start,
    stream: () => {
      let at = start
      return new ReadableStream<Uint8Array>({
        pull: controller => {
          const step = server.state.objects.get(url)?.synthetic ? SYNTHETIC_CHUNK : end - at
          const next = Math.min(end, at + step)
          controller.enqueue(readObject(url, key, signal, at, next))
          at = next
          if (at >= end) controller.close()
        },
      })
    },
    arrayBuffer: async () => {
      const bytes = readObject(url, key, signal, start, end)
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    },
    slice: (from = 0, to = end - start) => {
      const size = end - start
      const first = clamp(from, size)
      return blob(url, key, signal, start + first, start + Math.max(clamp(to, size), first))
    },
  })

  const collect = async (data: Blob | ReadableStream<Uint8Array>, size: number, putOptions: PutOptions) => {
    const { signal, onProgress } = putOptions
    const aborted = new Promise<never>((_, reject) => {
      if (signal?.aborted) reject(abortError(signal))
      signal?.addEventListener('abort', () => reject(abortError(signal)), { once: true })
    })
    aborted.catch(() => {})
    const stream = data instanceof Blob ? data.stream() : data
    const reader = stream.getReader()
    const chunks: Uint8Array[] = []
    let loaded = 0
    let reported = 0
    try {
      while (true) {
        const { done, value } = await Promise.race([reader.read(), aborted])
        if (done) break
        loaded += value.length
        if (loaded > size) throw fail('invalid', MESSAGES.shortStream)
        chunks.push(value)
        while (loaded - reported >= PART_BYTES) {
          reported += PART_BYTES
          onProgress?.({ loaded: reported, total: size })
        }
      }
    } catch (error) {
      reader.cancel().catch(() => {})
      throw error
    }
    if (loaded !== size) throw fail('invalid', MESSAGES.shortStream)
    if (reported < size || size === 0) onProgress?.({ loaded: size, total: size })
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.length
    }
    return bytes
  }

  const platform: Platform = {
    background: { supported: () => false, running: async () => false, start: async () => 'unsupported', stop: async () => {} },
    account: {
      info: () =>
        call('account.info', false, account =>
          account ? { id: `id-${account}`, name: account, image: null, premium: false, premiumUntil: null } : null),
      login: () =>
        call('account.login', false, async account => {
          if (!account) await setAccount(device.lastAccount ?? 'fake')
          return true
        }),
      logout: () => call('account.logout', false, () => setAccount(null)),
      onChange: callback =>
        call('account.onChange', false, () => {
          listeners.add(callback)
          return () => {
            listeners.delete(callback)
          }
        }),
    },
    files: {
      list: () =>
        call('files.list', true, account =>
          [...server.account(signedIn(account)).files.entries()]
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([path, file]) => ({ path, size: file.data.length, updatedAt: file.updatedAt }))),
      read: path =>
        call('files.read', true, account => {
          const files = server.account(signedIn(account)).files
          checkPath(path)
          const file = files.get(path)
          if (!file) throw fail('not-found', MESSAGES.notFound)
          if (device.locked) throw fail('locked', MESSAGES.locked)
          if (file.retired) throw fail('retired', MESSAGES.retired)
          return file.data.slice()
        }),
      write: (path, data) =>
        call('files.write', true, async account => {
          const name = signedIn(account)
          checkPath(path)
          if (device.locked) throw fail('locked', MESSAGES.locked)
          const { files } = server.account(name)
          const limits = server.state.limits
          const previous = files.get(path)
          if (data.length > limits.maxFileBytes) throw fail('too-large', MESSAGES.tooLarge)
          if (!previous && files.size >= limits.maxFiles) throw fail('object-cap', MESSAGES.fileCap)
          if (server.usedBytes(name) - (previous?.data.length ?? 0) + data.length > limits.quotaBytes) {
            throw fail('quota', MESSAGES.quota)
          }
          files.set(path, { data: data.slice(), updatedAt: server.stamp(), retired: false })
          await server.save()
        }),
      remove: path =>
        call('files.remove', true, async account => {
          const { files } = server.account(signedIn(account))
          checkPath(path)
          files.delete(path)
          await server.save()
        }),
      quota: () => call('files.quota', false, account => quota(signedIn(account))),
      unlock: () =>
        call('files.unlock', false, async account => {
          if (!account) return false
          device.locked = false
          await saveDevice()
          return true
        }),
    },
    objects: {
      available: () => call('objects.available', false, account => account !== null),
      put: (data, putOptions = {}) =>
        call('objects.put', true, async account => {
          if (!(data instanceof Blob) && !(data instanceof ReadableStream)) throw fail('invalid', MESSAGES.notAFile)
          const size = data instanceof Blob ? data.size : putOptions.size
          if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) throw fail('invalid', MESSAGES.badSize)
          if (putOptions.key !== undefined && !isKey(putOptions.key)) throw fail('invalid', MESSAGES.badKey)
          if (size > MAX_OBJECT_BYTES) throw fail('too-large', MESSAGES.objectTooLarge)
          const name = storing(account)
          const limits = server.state.limits
          if (server.state.objects.size >= limits.maxObjects && server.ownObjects(name).length >= limits.maxObjects) throw fail('object-cap', MESSAGES.objectCap)
          if (server.usedBytes(name) + sealedSize(size) > limits.quotaBytes) throw fail('quota', MESSAGES.objectQuota)
          const hour = server.account(name)
          if (server.time() - hour.hourStart >= 3_600_000) {
            hour.hourStart = server.time()
            hour.hourCount = 0
          }
          if (hour.hourCount >= limits.hourlyCreates) throw fail('rate', MESSAGES.rate)
          hour.hourCount++
          const key = putOptions.key ?? toBase64Url(crypto.getRandomValues(new Uint8Array(32)))
          const url = `${CDN}${crypto.randomUUID()}`
          const created = server.time()
          server.state.objects.set(url, {
            url, owner: name, key, data: null, size, status: 'uploading', created, seq: server.nextSeq(),
          })
          await server.save()
          try {
            const bytes = await collect(data, size, putOptions)
            const object = server.state.objects.get(url)
            if (!object) throw fail('not-found', MESSAGES.objectMissing)
            object.data = bytes
            object.status = 'ready'
            await server.save()
            return { url, size, status: 'ready' as const, created, key }
          } catch (error) {
            server.state.objects.delete(url)
            await server.save()
            throw error
          }
        }),
      get: (url, key, getOptions = {}) =>
        call('objects.get', false, () => {
          if (typeof url !== 'string' || !URL_PATTERN.test(url)) throw fail('invalid', MESSAGES.badUrl)
          if (!isKey(key)) throw fail('invalid', MESSAGES.badKey)
          const object = server.state.objects.get(url)
          if (!object || object.status !== 'ready') throw fail('not-found', MESSAGES.objectMissing)
          return blob(url, key, getOptions.signal, 0, object.size)
        }),
      list: (listOptions = {}) =>
        call('objects.list', true, account => {
          const name = storing(account)
          const limit = listOptions.limit ?? 1_000
          if (!Number.isInteger(limit) || limit < 1 || limit > 1_000) throw fail('invalid', MESSAGES.badLimit)
          const cursor = listOptions.cursor
          if (cursor !== undefined && !/^c\d+$/.test(cursor)) throw fail('invalid', MESSAGES.badCursor)
          const below = cursor === undefined ? Infinity : Number(cursor.slice(1))
          const all = server.ownObjects(name).filter(object => object.seq < below).sort((a, b) => b.seq - a.seq)
          const page = all.slice(0, limit)
          const last = page.at(-1)
          return {
            objects: page.map(({ url, size, status, created }) => ({ url, size, status, created })),
            ...(all.length > limit && last ? { cursor: `c${last.seq}` } : {}),
          }
        }),
      delete: url =>
        call('objects.delete', true, async account => {
          const name = storing(account)
          if (server.state.objects.get(url)?.owner === name) server.state.objects.delete(url)
          await server.save()
        }),
    },
    relay: {
      fetch: (url, init = {}) =>
        call('relay.fetch', false, () => {
          relay.calls.push({ url, headers: { ...init.headers } })
          if (relay.refused) throw fail('unavailable', 'relay refused')
          return globalThis.fetch(url, { headers: init.headers, signal: init.signal })
        }),
    },
    frames: options.frames ?? noFrames,
    packages: options.packages ?? {
      prepareWidget: () => Promise.reject(fail('unavailable', 'packages: not in this fake')),
      mount: () => Promise.reject(fail('unavailable', 'packages: not in this fake')),
    },
    setIdle: idle => void idleSaid.push(idle),
    social: options.social ?? { share: async () => ({ ok: true, sent: false }) },
  }

  return {
    ...platform,
    signIn: (name: string) => setAccount(name),
    signOut: () => setAccount(null),
    switchAccount: (name: string) => setAccount(name),
    currentAccount: () => device.account,
    setLocked: (locked: boolean) => {
      device.locked = locked
      return saveDevice()
    },
    /** What FKN Desktop was told, in order. */
    idleSaid: () => idleSaid,
    /** Every request handed to the relay, in order. */
    relayCalls: () => relay.calls,
    refuseRelay: (refused: boolean) => {
      relay.refused = refused
    },
    failNext: (member: Member, code: PlatformErrorCode) => {
      failures.set(member, code)
    },
    /** How many calls of a held member wait. */
    held: (member: Member) => waiting.get(member) ?? 0,
    hold: (member: Member): (() => void) => {
      let release = () => {}
      holds.set(member, new Promise<void>(resolve => {
        release = resolve
      }))
      return () => {
        holds.delete(member)
        release()
      }
    },
  }
}

export type FakeDevice = ReturnType<typeof createFakePlatform>
