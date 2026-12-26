import type { Backend } from '../../src/backends/port'
import type { Library } from '../../src/library/library'
import type { Platform, Quota } from '../../src/platform/port'
import type { JobStore } from '../../src/transfer/journal'
import type { Presence, Uploads, UploadsOptions } from '../../src/transfer/uploads'

import { afterEach } from 'vite-plus/test'

import { createFknBackend } from '../../src/backends/fkn'
import { openContent } from '../../src/backends/open'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { createUploads } from '../../src/transfer/uploads'
import { world } from '../library/helpers'
import { fakeMedia } from '../media/fake'

const runners: Uploads[] = []

afterEach(() => {
  for (const runner of runners.splice(0)) runner.close()
})

/** A backend whose puts are counted while in flight, and whose first `failures` puts reject with `code`. */
export const counted = (backend: Backend, failures = 0, code = 'unavailable') => {
  let flying = 0
  let most = 0
  let calls = 0
  const settled: Promise<unknown>[] = []
  let markRemoved = () => {}
  const removed = new Promise<void>(resolve => {
    markRemoved = resolve
  })
  const wrapped: Backend = {
    ...backend,
    remove: async replica => {
      await backend.remove(replica)
      markRemoved()
    },
    put: (data, options) => {
      calls++
      if (calls <= failures) return Promise.reject(Object.assign(new Error('put failed'), { code }))
      flying++
      most = Math.max(most, flying)
      const result = backend.put(data, options)
      const done = result.finally(() => flying--)
      settled.push(done.catch(() => {}))
      return done
    },
  }
  return {
    backend: wrapped,
    flying: () => flying,
    most: () => most,
    calls: () => calls,
    settled: () => Promise.all(settled),
    /** Resolves once the first remove has finished. */
    removed,
  }
}

/** Resolves once `check` holds, looking again on every notification of the runner. */
export const until = (uploads: Uploads, check: () => boolean) =>
  new Promise<void>(resolve => {
    if (check()) return resolve()
    const stop = uploads.subscribe(() => {
      if (!check()) return
      stop()
      resolve()
    })
  })

export const phases = (uploads: Uploads) => uploads.view().jobs.map(job => job.phase)

/** Resolves once no upload is under way. */
export const atRest = (uploads: Uploads) => until(uploads, () => !phases(uploads).includes('uploading'))

export const file = (name: string, text = name, lastModified = 1_700_000_000_000) =>
  new File([text], name, { type: 'text/plain', lastModified })

export const picked = (files: File[], path: string[] = []) => files.map(item => ({ file: item, path }))

export const nobody: Presence = { hold: () => {}, alive: async () => false }

/** A synced library on the fake with an upload runner over it; every part can be swapped. */
export const rig = async (options: {
  files?: (files: Platform['files']) => Platform['files']
  failures?: number
  code?: string
  journal?: JobStore
  tabId?: string
  presence?: Presence
  shared?: ReturnType<typeof world>
} = {}) => {
  const shared = options.shared ?? world()
  const platform = shared.device()
  const library = shared.open(options.files ? options.files(platform.files) : platform.files)
  await library.sync()
  const put = counted(createFknBackend(platform.objects), options.failures, options.code)
  const backends = new Map([[FKN_BACKEND, put.backend]])
  const journal = options.journal ?? createMemoryJobStore()
  const timers: Array<{ run: () => void, ms: number, live: boolean }> = []
  let quota: Quota | null = null
  const start = (extra: Partial<UploadsOptions> = {}) => {
    const uploads = createUploads({
      library,
      backends: () => backends,
      journal,
      tabId: options.tabId ?? 'tab-a',
      presence: options.presence ?? nobody,
      quota: () => quota,
      refreshQuota: async () => {
        quota = await platform.files.quota()
      },
      now: shared.server.time,
      media: fakeMedia(),
      schedule: (run, ms) => {
        const timer = { run, ms, live: true }
        timers.push(timer)
        return () => {
          timer.live = false
        }
      },
      ...extra,
    })
    runners.push(uploads)
    return uploads
  }
  return {
    ...shared,
    platform,
    library,
    backends,
    put,
    journal,
    timers,
    setQuota: (next: Quota | null) => {
      quota = next
    },
    start,
    fire: (ms: number) => {
      for (const timer of timers.filter(item => item.live && item.ms === ms)) {
        timer.live = false
        timer.run()
      }
    },
  }
}

/** The file nodes named `name` in a library's view. */
export const named = (library: Library, name: string) =>
  [...library.view().nodes.values()].filter(node => isFile(node) && node.name === name)

export const textOf = async (library: Library, backends: ReadonlyMap<string, Backend>, name: string) => {
  const node = named(library, name)[0]
  const content = node && isFile(node) ? library.view().contents.get(node.contentId) : undefined
  if (!content) return null
  return new Response((await openContent(backends, content)).read(0, content.size)).text()
}
