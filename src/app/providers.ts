import type { Health } from '../backends/open'
import type { Id } from '../domain/types'
import type { Parts } from '../transfer/purge'
import type { CrawlStore } from './crawl'

import { crawledFileId, normalizeCrawlPath } from '../domain/crawl'
import { exposure } from '../domain/share-manifest'
import { isTrashed } from '../domain/tree'
import { FKN_BACKEND, isFile } from '../domain/types'
import { replicate } from '../transfer/reconcile'

/** One in-flight replica add, remove, or adopt operation for a file or crawled item. */
export type ProviderUpdate = {
  rowId: Id
  contentId: Id | null
  name: string
  backendId: string
  enabled: boolean
}

/** Commands for managing which configured providers hold a copy of a file. */
export type ProviderCommands = {
  subscribe: (listener: () => void) => () => void
  /** Same reference until the active update list changes. */
  view: () => readonly ProviderUpdate[]
  /** Enables or removes a file's replica on `backendId`. Refuses removing the last remaining copy or an exposed FKN link copy. */
  set: (fileId: Id, backendId: string, enabled: boolean) => Promise<void>
  /** Copies a crawled file onto `targetBackendId` and adopts it into Drive while tracking in-flight state. */
  adopt: (sourceBackendId: Id, path: string, size: number, modified: number, targetBackendId: string) => Promise<Id>
  close: () => void
}

type Deps = Parts & {
  health?: Health
  refreshQuota?: () => void
  onRemoved?: (backendId: string, locator: string) => void
  adopt?: CrawlStore['adopt']
}

/** Per-file provider toggle commands, serialized per content so concurrent toggles cannot drop the last copy. */
export const createProviders = (deps: Deps): ProviderCommands => {
  const { library } = deps
  const queues = new Map<Id, Promise<unknown>>()
  const listeners = new Set<() => void>()
  const active: ProviderUpdate[] = []
  let snapshot: readonly ProviderUpdate[] = []

  const publish = () => {
    snapshot = active.length === 0 ? [] : [...active]
    for (const listener of listeners) listener()
  }

  const add = (entry: ProviderUpdate) => {
    active.push(entry)
    publish()
  }

  const remove = (entry: ProviderUpdate) => {
    const index = active.indexOf(entry)
    if (index < 0) return
    active.splice(index, 1)
    publish()
  }

  const serialize = <T>(contentId: Id, run: () => Promise<T>): Promise<T> => {
    const previous = queues.get(contentId) ?? Promise.resolve()
    const next = previous.then(run, run)
    const tracked = next.catch(() => {})
    queues.set(contentId, tracked)
    void tracked.then(() => {
      if (queues.get(contentId) === tracked) queues.delete(contentId)
    })
    return next
  }

  return {
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    view: () => snapshot,
    set: (fileId, backendId, enabled) => {
      const initialView = library.view()
      const initialNode = initialView.nodes.get(fileId)
      if (!initialNode || !isFile(initialNode) || isTrashed(initialView, fileId)) {
        return Promise.reject(new Error('This file is gone.'))
      }
      if (backendId !== FKN_BACKEND && !initialView.backends.has(backendId)) {
        return Promise.reject(new Error('That storage is gone.'))
      }

      const entry: ProviderUpdate = {
        rowId: fileId,
        contentId: initialNode.contentId,
        name: initialNode.name,
        backendId,
        enabled,
      }
      add(entry)
      return serialize(initialNode.contentId, async () => {
        const view = library.view()
        const node = view.nodes.get(fileId)
        if (!node || !isFile(node) || isTrashed(view, fileId)) throw new Error('This file is gone.')
        const content = view.contents.get(node.contentId)
        if (!content) throw new Error('This file is gone.')
        if (backendId !== FKN_BACKEND && !view.backends.has(backendId)) throw new Error('That storage is gone.')

        if (enabled) {
          if (content.replicas.some(replica => replica.backendId === backendId)) {
            if (content.omitted?.includes(backendId)) {
              await library.commit([{ e: 'content', id: content.id, g: 'omit', k: backendId, v: false }])
            }
            return
          }
          await replicate(deps, content, backendId, deps.health, { clearOmit: true })
          if (backendId === FKN_BACKEND) deps.refreshQuota?.()
          return
        }

        const replica = content.replicas.find(each => each.backendId === backendId)
        if (!replica) return
        const exists = (id: string) => id === FKN_BACKEND || view.backends.has(id)
        if (!content.replicas.some(each => each.backendId !== backendId && exists(each.backendId))) {
          throw new Error('A file must be kept on at least one storage.')
        }
        if (backendId === FKN_BACKEND && exposure(view).has(content.id)) {
          throw new Error('Stop sharing this file before removing it from FKN Storage.')
        }
        const backend = deps.backends().get(backendId)
        if (!backend) throw new Error('This storage is not available here.')

        await library.commit([
          { e: 'content', id: content.id, g: 'omit', k: backendId, v: true },
          { e: 'content', id: content.id, g: 'replica', k: backendId, v: null },
        ])
        const removedRemote = await backend.remove(replica).then(() => true, () => false)
        if (removedRemote) deps.onRemoved?.(backendId, replica.locator)
        if (backendId === FKN_BACKEND) deps.refreshQuota?.()
      }).finally(() => remove(entry))
    },
    adopt: (sourceBackendId, path, size, modified, targetBackendId) => {
      if (!deps.adopt) return Promise.reject(new Error('This storage is not available here.'))
      const normalized = normalizeCrawlPath(path)
      if (normalized === null) return Promise.reject(new Error('This file is gone.'))
      if (sourceBackendId === targetBackendId) return Promise.reject(new Error('Choose another storage.'))

      const entry: ProviderUpdate = {
        rowId: crawledFileId(sourceBackendId, normalized),
        contentId: null,
        name: normalized.split('/').at(-1) ?? normalized,
        backendId: targetBackendId,
        enabled: true,
      }
      add(entry)
      return deps.adopt(sourceBackendId, normalized, size, modified, targetBackendId).finally(() => remove(entry))
    },
    close: () => {
      listeners.clear()
    },
  }
}
