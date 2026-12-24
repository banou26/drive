export type FakeFile = { data: Uint8Array, updatedAt: string, retired: boolean }

export type FakeObject = {
  url: string
  owner: string
  key: string
  data: Uint8Array | null
  synthetic?: { head: Uint8Array, counted: boolean }
  size: number
  status: 'uploading' | 'ready'
  created: number
  seq: number
}

export type FakeAccount = { files: Map<string, FakeFile>, hourStart: number, hourCount: number }

export type FakeLimits = {
  quotaBytes: number
  maxFiles: number
  maxFileBytes: number
  maxObjects: number
  hourlyCreates: number
}

export type FakeServerState = {
  clockOffset: number
  lastStamp: number
  seq: number
  limits: FakeLimits
  accounts: Map<string, FakeAccount>
  objects: Map<string, FakeObject>
}

const RECORD_BYTES = 1_048_576
const CDN = 'https://cdn.fkn.app/'

export const sealedSize = (size: number): number => size + 28 * Math.max(1, Math.ceil(size / RECORD_BYTES))

const emptyState = (): FakeServerState => ({
  clockOffset: 0,
  lastStamp: 0,
  seq: 0,
  limits: {
    quotaBytes: 1_000_000_000,
    maxFiles: 10_000,
    maxFileBytes: 100_000_000,
    maxObjects: 10_000,
    hourlyCreates: 1_000,
  },
  accounts: new Map(),
  objects: new Map(),
})

export type FakeServerOptions = {
  now?: () => number
  state?: FakeServerState
  persist?: (state: FakeServerState) => Promise<void>
}

export const createFakeServer = ({ now = Date.now, state = emptyState(), persist }: FakeServerOptions = {}) => {
  const time = () => now() + state.clockOffset
  const save = () => persist?.(state) ?? Promise.resolve()

  const account = (name: string): FakeAccount => {
    const existing = state.accounts.get(name)
    if (existing) return existing
    const created: FakeAccount = { files: new Map(), hourStart: 0, hourCount: 0 }
    state.accounts.set(name, created)
    return created
  }

  const ownObjects = (name: string) => [...state.objects.values()].filter(object => object.owner === name)

  return {
    state,
    time,
    save,
    account,
    ownObjects,
    stamp: (): string => {
      state.lastStamp = Math.max(time(), state.lastStamp + 1)
      return new Date(state.lastStamp).toISOString()
    },
    nextSeq: () => ++state.seq,
    usedBytes: (name: string): number => {
      let used = 0
      for (const file of account(name).files.values()) used += file.data.length
      for (const object of state.objects.values()) {
        if (object.owner === name && object.synthetic?.counted !== false) used += sealedSize(object.size)
      }
      return used
    },
    /** A ready object of `size` bytes computed on demand, `head` then `offset % 251`, so it costs no memory. Answers its url. */
    seedObject: async (options: { owner: string, size: number, key: string, head: Uint8Array, counted?: boolean }) => {
      const url = `${CDN}${crypto.randomUUID()}`
      const synthetic = { head: options.head.slice(), counted: options.counted ?? true }
      state.objects.set(url, {
        url, owner: options.owner, key: options.key, data: null, synthetic, size: options.size, status: 'ready',
        created: time(), seq: ++state.seq,
      })
      await save()
      return url
    },
    setRetired: (name: string, path: string) => {
      const file = account(name).files.get(path)
      if (file) file.retired = true
      return save()
    },
    setQuotaLimit: (bytes: number) => {
      state.limits.quotaBytes = bytes
      return save()
    },
    setObjectCap: (count: number) => {
      state.limits.maxObjects = count
      return save()
    },
    setHourlyCreates: (count: number) => {
      state.limits.hourlyCreates = count
      return save()
    },
    advance: (ms: number) => {
      state.clockOffset += ms
      return save()
    },
    filePaths: (name: string): string[] => [...account(name).files.keys()].sort(),
    objectUrls: (name: string): string[] => ownObjects(name).map(object => object.url),
  }
}

export type FakeServer = ReturnType<typeof createFakeServer>
