import type { BackendEntry, LibraryView } from '../domain/types'
import type { FrameJar, Platform } from '../platform/port'
import type { LocalHandles } from './local-handles'
import type { Backend } from './port'
import type { RawStore, TestResult } from './raw'
import type { SiteProvider } from './site/agent'
import type { Seen, SiteSession } from './site/session'

import { FKN_BACKEND } from '../domain/types'
import { createExternalBackend } from './external'
import { createFknBackend } from './fkn'
import { createLocalStore } from './raw/local'
import { createS3Store } from './raw/s3'
import { createWebDavStore } from './raw/webdav'
import { PROVIDERS } from './site/providers'
import { createSiteSession } from './site/session'
import { createRefusingStore, createSiteStore } from './site/store'

/**
 * What storage inside another service's web app needs. `mount` answers a NEW iframe element on every call, since an
 * attachment cannot be made twice on one iframe. `providers` are the services this build knows, the built-in list by default.
 */
export type SiteDeps = {
  frames: Platform['frames']
  mount: () => HTMLIFrameElement
  providers?: ReadonlyMap<string, SiteProvider>
  /** Where a site backend remembers that this device signed in to it, in memory by default. */
  seen?: (backendId: string) => Seen
}

export type BackendDeps = { objects: Platform['objects'], relay: Platform['relay'], handles: LocalHandles, sites?: SiteDeps }

type StoreDeps = Pick<BackendDeps, 'relay' | 'handles' | 'sites'>

/**
 * The provider that serves `entry` in this build: none when the build does not know it, or when the entry asks for the
 * browser's own session and the provider does not work there.
 */
export const servedProvider = (providers: ReadonlyMap<string, SiteProvider>, entry: { provider: string, jar: FrameJar }) => {
  const provider = providers.get(entry.provider)
  return provider && (entry.jar !== 'native' || provider.native) ? provider : undefined
}

const rawStoreOf = (entry: BackendEntry, deps: StoreDeps): { raw: RawStore, session: SiteSession | null } => {
  if (entry.kind === 's3') return { raw: createS3Store(entry, { relay: deps.relay }), session: null }
  if (entry.kind === 'webdav') return { raw: createWebDavStore(entry), session: null }
  if (entry.kind === 'local') return { raw: createLocalStore(entry.id, deps.handles), session: null }
  if (!deps.sites) return { raw: createRefusingStore('unavailable', 'This storage is reached through a frame, which is not here.'), session: null }
  const provider = servedProvider(deps.sites.providers ?? PROVIDERS, entry)
  if (!provider) return { raw: createRefusingStore('not-found', `No storage service is known as ${entry.provider}.`), session: null }
  const session = createSiteSession({ frames: deps.sites.frames, mount: deps.sites.mount, provider, config: entry, seen: deps.sites.seen?.(entry.id) })
  return { raw: createSiteStore(session), session }
}

const canonical = (value: unknown): string =>
  value && typeof value === 'object'
    ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`
    : JSON.stringify(value)

type Built = { config: string, backend: Backend, session: SiteSession | null, writing: Set<string> }

/** The backends a view names: FKN always, and one per added backend, each built once and again only when its config changes. */
export const createBackends = (deps: BackendDeps) => {
  const fkn = createFknBackend(deps.objects)
  let built = new Map<string, Built>()
  let current: ReadonlyMap<string, Backend> = new Map([[FKN_BACKEND, fkn]])
  const make = (entry: BackendEntry, config: string, writing = new Set<string>()): Built => {
    const { raw, session } = rawStoreOf(entry, deps)
    return { config, backend: createExternalBackend(entry, raw, { writing }), session, writing }
  }
  return {
    for: (view: LibraryView): ReadonlyMap<string, Backend> => {
      const next = new Map<string, Built>()
      for (const entry of view.backends.values()) {
        const config = canonical(entry)
        const kept = built.get(entry.id)
        next.set(entry.id, kept?.config === config ? kept : make(entry, config, kept?.writing))
      }
      const changed = next.size !== built.size || [...next].some(([id, each]) => built.get(id) !== each)
      for (const [id, each] of built) if (next.get(id) !== each) each.session?.close()
      built = next
      if (changed) current = new Map([[FKN_BACKEND, fkn], ...[...next].map(([id, each]) => [id, each.backend] as const)])
      return current
    },
    /** A site backend's session on this tab, `null` for any other backend or one not built yet. */
    site: (id: string): SiteSession | null => built.get(id)?.session ?? null,
    close: () => {
      for (const each of built.values()) each.session?.close()
    },
  }
}

/** Tries a backend before it is added: a store of its own writes, reads back and removes a probe. */
export const testBackend = async (entry: BackendEntry, deps: StoreDeps): Promise<TestResult> => {
  const { raw, session } = rawStoreOf(entry, deps)
  try {
    return await raw.test()
  } finally {
    session?.close()
  }
}
