import type { Backend } from '../../src/backends/port'
import type { Draft } from '../../src/domain/ops'
import type { BackendConfig, Id } from '../../src/domain/types'
import type { Library, Locks } from '../../src/library/library'
import type { Platform } from '../../src/platform/port'

import { afterEach } from 'vite-plus/test'

import { createStorage } from '../../src/app/storage'
import { createExternalBackend } from '../../src/backends/external'
import { createFknBackend } from '../../src/backends/fkn'
import { createMemoryLocalHandles } from '../../src/backends/local-handles'
import { createHealth, openContent } from '../../src/backends/open'
import { newKey } from '../../src/crypto/dkc1'
import { hashFile } from '../../src/crypto/sha256'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { placeOf } from '../../src/transfer/policy'
import { createReconciler } from '../../src/transfer/reconcile'
import { createMemoryStore } from '../fake/raw'
import { world } from '../library/helpers'

const closers: Array<() => void> = []

afterEach(() => {
  for (const close of closers.splice(0)) close()
})

export const dav = (name: string, encrypted: boolean, mirror = false): BackendConfig =>
  ({ kind: 'webdav', name, url: 'https://dav.example.test/files/', auth: null, encrypted, mirror })

/** A fake account on a clock that moves only when advanced, whose added backends are in-memory stores every device shares. */
export const storageWorld = () => {
  const shared = world({ now: () => 1_700_000_000_000 })
  const stores = new Map<string, ReturnType<typeof createMemoryStore>>()
  const storeOf = (id: string) => {
    const store = stores.get(id) ?? createMemoryStore()
    stores.set(id, store)
    return store
  }

  const device = async (options: {
    locks?: Locks
    files?: (files: Platform['files']) => Platform['files']
    refreshQuota?: () => void
    /** The wait before the name of a removed copy is free. */
    settle?: () => Promise<unknown>
    /** The wait before a copy just made is looked at again. */
    recheck?: () => Promise<unknown>
    /** The same for two tabs of one browser. */
    seed?: string
  } = {}) => {
    const platform = shared.device()
    const library = shared.open(options.files ? options.files(platform.files) : platform.files)
    await library.sync()
    const fkn = createFknBackend(platform.objects)
    const wraps = new Map<string, (backend: Backend) => Backend>()
    const backends = () => {
      const map = new Map<string, Backend>([[FKN_BACKEND, fkn]])
      for (const entry of library.view().backends.values()) map.set(entry.id, createExternalBackend(entry, storeOf(entry.id).store))
      for (const [id, wrap] of wraps) {
        const backend = map.get(id)
        if (backend) map.set(id, wrap(backend))
      }
      return map
    }
    const parts = { library, backends, seed: options.seed ?? crypto.randomUUID(), now: shared.server.time }
    const health = createHealth(shared.server.time)
    const storage = createStorage(parts, { relay: platform.relay, handles: createMemoryLocalHandles() })
    const timers: Array<{ run: () => void, ms: number, live: boolean }> = []
    const make = () => {
      const made = createReconciler({
        parts,
        locks: options.locks,
        now: shared.server.time,
        health,
        refreshQuota: options.refreshQuota,
        wait: async ms => (ms < 5_000 ? options.recheck : options.settle)?.(),
        schedule: (run, ms) => {
          const timer = { run, ms, live: true }
          timers.push(timer)
          return () => {
            timer.live = false
          }
        },
      })
      closers.push(made.close)
      return made
    }
    let reconciler = make()
    /** A new reconciler in place of the current one, as after a reload. */
    const restart = () => {
      reconciler.close()
      reconciler = make()
    }

    /** Fires the live timers due within `ms` and waits for the pass they start. */
    const fire = async (ms: number) => {
      for (const timer of timers.filter(each => each.live && each.ms <= ms)) {
        timer.live = false
        timer.run()
      }
      await reconciler.idle()
    }

    /** One pass, as a kick that has waited out its 2 s. */
    const pass = async () => {
      reconciler.kick()
      await fire(2_000)
    }

    /** Stores `text` on each of `on` under one key and commits a file for it. */
    const addFile = async (id: Id, name: string, text: string, on: string[], parentId: Id | null = null) => {
      const key = newKey()
      const contentId = `c-${id}`
      const node: Draft[] = [
        { e: 'file', id, g: 'born', v: 1 },
        { e: 'file', id, g: 'name', v: name },
        { e: 'file', id, g: 'parent', v: parentId },
        { e: 'file', id, g: 'body', v: { contentId, modifiedAt: 1 } },
      ]
      const blob = { size: text.length, mime: 'text/plain', key, sha256: await hashFile(new Blob([text])) }
      const drafts: Draft[] = [{ e: 'content', id: contentId, g: 'blob', v: blob }, ...node]
      await library.commit(drafts)
      const place = placeOf(library.view(), contentId) ?? undefined
      for (const backendId of on) {
        const stored = await backends().get(backendId)!.put(new Blob([text]), { key, place })
        const { backendId: k, ...replica } = stored.replica
        await library.commit([{ e: 'content', id: contentId, g: 'replica', k, v: replica }])
      }
      return contentId
    }

    const read = async (name: string) => {
      const node = [...library.view().nodes.values()].find(each => isFile(each) && each.name === name)
      const content = node && isFile(node) ? library.view().contents.get(node.contentId) : undefined
      if (!content) return null
      return new Response((await openContent(backends(), content, undefined, health)).read(0, content.size)).text()
    }

    return { platform, library, fkn, backends, wraps, parts, health, storage, reconciler: () => reconciler, restart, timers, fire, pass, addFile, read }
  }

  return { ...shared, stores, storeOf, device }
}

/** The paths an in-memory store holds. */
export const pathsOf = (store: ReturnType<typeof createMemoryStore>) => [...store.objects.keys()].sort()

/** What an in-memory store itself holds at `path`, where reading a file may answer from another copy of it. */
export const textAt = (store: ReturnType<typeof createMemoryStore>, path: string) => {
  const object = store.objects.get(path)
  return object ? new TextDecoder().decode(object.bytes) : null
}

export const replicaOn = (library: Library, contentId: string, backendId: string) =>
  library.view().contents.get(contentId)?.replicas.find(replica => replica.backendId === backendId)
