import type { BackendEntry, LibraryView } from '../domain/types'
import type { Platform } from '../platform/port'
import type { LocalHandles } from './local-handles'
import type { Backend } from './port'
import type { RawStore, TestResult } from './raw'

import { FKN_BACKEND } from '../domain/types'
import { createExternalBackend } from './external'
import { createFknBackend } from './fkn'
import { createLocalStore } from './raw/local'
import { createS3Store } from './raw/s3'
import { createWebDavStore } from './raw/webdav'

export type BackendDeps = { objects: Platform['objects'], relay: Platform['relay'], handles: LocalHandles }

const rawStoreOf = (entry: BackendEntry, deps: Pick<BackendDeps, 'relay' | 'handles'>): RawStore => {
  if (entry.kind === 's3') return createS3Store(entry, { relay: deps.relay })
  if (entry.kind === 'webdav') return createWebDavStore(entry)
  return createLocalStore(entry.id, deps.handles)
}

const canonical = (value: unknown): string =>
  value && typeof value === 'object'
    ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`
    : JSON.stringify(value)

/** The backends a view names: FKN always, and one per added backend, each built once and again only when its config changes. */
export const createBackends = (deps: BackendDeps) => {
  const fkn = createFknBackend(deps.objects)
  let built = new Map<string, { config: string, backend: Backend }>()
  let current: ReadonlyMap<string, Backend> = new Map([[FKN_BACKEND, fkn]])
  return {
    for: (view: LibraryView): ReadonlyMap<string, Backend> => {
      const next = new Map<string, { config: string, backend: Backend }>()
      for (const entry of view.backends.values()) {
        const config = canonical(entry)
        const kept = built.get(entry.id)
        next.set(entry.id, kept?.config === config ? kept : { config, backend: createExternalBackend(entry, rawStoreOf(entry, deps)) })
      }
      const changed = next.size !== built.size || [...next].some(([id, each]) => built.get(id) !== each)
      built = next
      if (changed) current = new Map([[FKN_BACKEND, fkn], ...[...next].map(([id, each]) => [id, each.backend] as const)])
      return current
    },
  }
}

/** Tries a backend before it is added: a store of its own writes, reads back and removes a probe. */
export const testBackend = (entry: BackendEntry, deps: Pick<BackendDeps, 'relay' | 'handles'>): Promise<TestResult> =>
  rawStoreOf(entry, deps).test()
