import type { Health } from '../backends/open'
import type { Id } from '../domain/types'
import type { Parts } from '../transfer/purge'

import { isLinked } from '../domain/share-manifest'
import { isTrashed } from '../domain/tree'
import { FKN_BACKEND, isFile } from '../domain/types'
import { withdraw } from '../transfer/purge'
import { replicate } from '../transfer/reconcile'

/** Work under way on the copy of a file, or on a file or folder that Drive only lists. */
export type ProviderUpdate = {
  rowId: Id
  contentId: Id | null
  name: string
  backendId: string
}

/** Commands for managing which configured providers hold a copy of a file. */
export type ProviderCommands = {
  subscribe: (listener: () => void) => () => void
  /** Same reference until the active update list changes. */
  view: () => readonly ProviderUpdate[]
  /** Copies a file to `backendId` or leaves its copy there to the reconciler to remove. Refuses for its last copy or an FKN copy a link opens. */
  set: (fileId: Id, backendId: string, enabled: boolean) => Promise<void>
  /** Shows `update` in the view while `run` is under way. */
  track: <T>(update: ProviderUpdate, run: () => Promise<T>) => Promise<T>
  close: () => void
}

type Deps = Parts & {
  health?: Health
  refreshQuota?: () => void
}

/** Per-file provider toggle commands, serialized per content so concurrent toggles cannot drop the last copy. */
export const createProviders = (deps: Deps): ProviderCommands => {
  const { library } = deps
  // Not the seed of the browser: another of its tabs may be at the same copy, and drops the one it made when that is for nothing.
  const parts: Parts = { ...deps, seed: crypto.randomUUID() }
  const queues = new Map<Id, Promise<unknown>>()
  const listeners = new Set<() => void>()
  const active: ProviderUpdate[] = []
  let snapshot: readonly ProviderUpdate[] = []

  const publish = () => {
    snapshot = active.length === 0 ? [] : [...active]
    for (const listener of listeners) listener()
  }

  const track: ProviderCommands['track'] = (update, run) => {
    active.push(update)
    publish()
    return run().finally(() => {
      active.splice(active.indexOf(update), 1)
      publish()
    })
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

      const { contentId, name } = initialNode
      return track({ rowId: fileId, contentId, name, backendId }, () => serialize(contentId, async () => {
        // Another device may have switched off the other copy.
        await library.sync()
        const view = library.view()
        const node = view.nodes.get(fileId)
        if (!node || !isFile(node) || isTrashed(view, fileId)) throw new Error('This file is gone.')
        const content = view.contents.get(node.contentId)
        if (!content) throw new Error('This file is gone.')
        if (backendId !== FKN_BACKEND && !view.backends.has(backendId)) throw new Error('That storage is gone.')

        if (enabled) {
          await replicate(parts, content, backendId, deps.health, { clearOmit: true })
          if (backendId === FKN_BACKEND) deps.refreshQuota?.()
          return
        }

        if (!content.replicas.some(each => each.backendId === backendId)) return
        if (await withdraw(deps, backendId, [content.id], { lasting: true }) === 0) {
          throw new Error(backendId === FKN_BACKEND && isLinked(library.view(), content.id)
            ? 'Stop sharing this file before removing it from FKN Storage.'
            : 'A file must be kept on at least one storage.')
        }
      }))
    },
    track,
    close: () => {
      listeners.clear()
    },
  }
}
