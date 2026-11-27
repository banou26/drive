import type { LocalHandles } from '../backends/local-handles'
import type { TestResult } from '../backends/raw'
import type { SiteDeps } from '../backends/registry'
import type { SiteProvider } from '../backends/site/agent'
import type { SiteSession } from '../backends/site/session'
import type { BackendConfig, BackendEntry, Content, Id, Replica } from '../domain/types'
import type { Platform } from '../platform/port'
import type { Parts } from '../transfer/purge'

import { SETTINGS_ID } from '../domain/ops'
import { exposure } from '../domain/share-manifest'
import { FKN_BACKEND } from '../domain/types'
import { createMemoryLocalHandles } from '../backends/local-handles'
import { servedProvider, testBackend } from '../backends/registry'
import { PROVIDERS } from '../backends/site/providers'
import { pool } from '../library/sync'
import { isPack } from '../domain/photos'
import { liveContents, targetsOf } from '../transfer/policy'

export type { TestResult }

/**
 * `needs-sign-in` is a site never signed in on this device, `signed-out` one signed out since, and `no-service` a
 * site whose service this build cannot reach.
 */
export type StorageStatus = 'ready' | 'needs-folder' | 'needs-permission' | 'needs-sign-in' | 'signed-out' | 'no-service'

/** A service a site storage can be in; `native` when it also works in the browser's own session. */
export type Service = { id: string, name: string, native: boolean }

/** The commands over added storage. Each is one commit unless said, and resolves once it is stored. */
export type StorageCommands = {
  add: (config: BackendConfig) => Promise<Id>
  /** Refuses a change of `kind` or of `encrypted`: a storage keeps the mode it was made with. */
  update: (id: Id, config: BackendConfig) => Promise<void>
  setPrimary: (id: string) => Promise<void>
  setMirror: (id: Id, on: boolean) => Promise<void>
  setFknMirror: (on: boolean) => Promise<void>
  /**
   * Forgets a storage and every copy on it, leaving the copies themselves where they are. Refused for the primary, and
   * when a live content has its only copy there: the rejection then carries how many in `count`.
   */
  remove: (id: Id) => Promise<void>
  /**
   * Drops every copy on `id` that has a copy on another existing storage, in commits of at most 200, then removes them.
   * A sole copy is kept, and so is an FKN copy a live link names. Refused for a target of the current settings.
   */
  evacuate: (id: string) => Promise<{ removed: number, kept: number }>
  /** Tries a storage before it is saved. `folder` stands in for a local storage's folder on this device. */
  test: (entry: BackendEntry, folder?: FileSystemDirectoryHandle) => Promise<TestResult>
  /**
   * Whether this device can use the storage: a local folder needs a folder chosen here and access to it, a site a session.
   * A site not asked yet is asked now, which attaches its page.
   */
  status: (id: Id) => Promise<StorageStatus>
  /** Calls `listener` when a site's session changes, until the answer is called. */
  watch: (id: Id, listener: () => void) => () => void
  /** The services a site storage can be added in. */
  services: Service[]
  /** Whether a site storage can use the person's own browser session here. */
  extension: () => boolean
  /**
   * Opens the service's sign-in window, so it must be called first thing in a click handler, and resolves `true` once
   * the site is signed in, `false` when the window closed or the service was not allowed.
   */
  signIn: (id: Id) => Promise<boolean>
  linkFolder: (id: Id, handle: FileSystemDirectoryHandle) => Promise<void>
  /** Asks the person for access to the folder. Needs a user gesture. */
  allow: (id: Id) => Promise<boolean>
}

const BATCH = 200
const REMOVERS = 5

const refuse = (message: string, extra: object = {}) => Promise.reject(Object.assign(new Error(message), extra))

export const createStorage = (parts: Parts, deps: {
  relay: Platform['relay']
  handles: LocalHandles
  sites?: SiteDeps
  /** The session of a site backend on this tab. */
  site?: (id: Id) => SiteSession | null
  /** Called when a folder becomes usable, so the copies it wants can be made. */
  changed?: () => void
  newId?: () => Id
}): StorageCommands => {
  const { library } = parts
  const newId = deps.newId ?? (() => crypto.randomUUID())
  const setConfig = (id: Id, v: BackendConfig) => library.commit([{ e: 'backend', id, g: 'config', v }])
  const setStorage = (change: { primary?: string, fknMirror?: boolean }) =>
    library.commit([{ e: 'settings', id: SETTINGS_ID, g: 'storage', v: { ...library.view().storage, ...change } }])
  const entryOf = (id: Id) => library.view().backends.get(id)
  const providers = deps.sites ? deps.sites.providers ?? PROVIDERS : new Map<string, SiteProvider>()
  const sessionOf = (id: Id) => {
    parts.backends()
    return deps.site?.(id) ?? null
  }

  return {
    add: async config => {
      const id = newId()
      await setConfig(id, config)
      return id
    },
    update: (id, config) => {
      const entry = entryOf(id)
      if (!entry) return refuse('That storage is gone.')
      if (entry.kind !== config.kind || entry.encrypted !== config.encrypted) return refuse('A storage keeps its kind and its mode.')
      if (entry.kind === 'site' && config.kind === 'site' && (entry.provider !== config.provider || entry.jar !== config.jar)) {
        return refuse('A storage keeps its service and its session.')
      }
      return setConfig(id, config)
    },
    setPrimary: id => (id === FKN_BACKEND || entryOf(id) ? setStorage({ primary: id }) : refuse('That storage is gone.')),
    setMirror: (id, on) => {
      const entry = entryOf(id)
      if (!entry) return refuse('That storage is gone.')
      const { id: backendId, ...config } = entry
      return setConfig(backendId, { ...config, mirror: on })
    },
    setFknMirror: on => setStorage({ fknMirror: on }),
    remove: id => {
      const view = library.view()
      if (!view.backends.has(id)) return refuse('That storage is gone.')
      if (view.storage.primary === id) return refuse('The default storage cannot be removed.')
      // A pack that exists only there does not hold the storage back: its pictures are made again from the photos.
      const sole = liveContents(view).filter(content =>
        !isPack(content) && content.replicas.length > 0 && content.replicas.every(replica => replica.backendId === id)).length
      if (sole > 0) return refuse(`${sole} ${sole === 1 ? 'file exists' : 'files exist'} only on this storage.`, { count: sole })
      return library.commit([
        { e: 'backend', id, g: 'dead', v: true },
        ...[...view.contents.values()]
          .filter(content => content.replicas.some(replica => replica.backendId === id))
          .map(content => ({ e: 'content', id: content.id, g: 'replica', k: id, v: null }) as const),
      ])
    },
    evacuate: async id => {
      const view = library.view()
      if (targetsOf(view).includes(id)) return refuse('This storage is still in use.')
      const exists = (backendId: string) => backendId === FKN_BACKEND || view.backends.has(backendId)
      const linked = exposure(view)
      const dropped: Array<{ content: Content, replica: Replica }> = []
      let kept = 0
      for (const content of view.contents.values()) {
        const replica = content.replicas.find(each => each.backendId === id)
        if (!replica) continue
        const elsewhere = content.replicas.some(each => each.backendId !== id && exists(each.backendId))
        if (!elsewhere || (id === FKN_BACKEND && linked.has(content.id))) kept++
        else dropped.push({ content, replica })
      }
      for (let at = 0; at < dropped.length; at += BATCH) {
        await library.commit(dropped.slice(at, at + BATCH).map(({ content }) => ({ e: 'content', id: content.id, g: 'replica', k: id, v: null })))
      }
      const backend = parts.backends().get(id)
      await pool(dropped, REMOVERS, async ({ replica }) => {
        await backend?.remove(replica).catch(() => {})
      })
      return { removed: dropped.length, kept }
    },
    test: async (entry, folder) => {
      if (!folder) return testBackend(entry, deps)
      const handles = createMemoryLocalHandles()
      await handles.set(entry.id, folder)
      return testBackend(entry, { ...deps, handles })
    },
    status: async id => {
      const kind = entryOf(id)?.kind
      if (kind === 'site') {
        const session = sessionOf(id)
        if (!session) return 'no-service'
        // Never asks the service: that would attach its page and ask to run code there on a page view, not a click.
        if (session.status() !== 'signed-out') return 'ready'
        // A sign-in button is about to show: have the frame code loaded so its window can open on the click itself.
        deps.sites?.frames.warm()
        return session.seen() ? 'signed-out' : 'needs-sign-in'
      }
      if (kind !== 'local') return 'ready'
      if (!await deps.handles.get(id)) return 'needs-folder'
      return await deps.handles.permission(id) === 'granted' ? 'ready' : 'needs-permission'
    },
    watch: (id, listener) => sessionOf(id)?.subscribe(listener) ?? (() => {}),
    services: [...providers.values()].map(({ id, name, native }) => ({ id, name, native: native === true })),
    extension: () => deps.sites?.frames.extension() ?? false,
    signIn: id => {
      const entry = entryOf(id)
      const session = sessionOf(id)
      const provider = entry?.kind === 'site' ? servedProvider(providers, entry) : undefined
      if (!deps.sites || entry?.kind !== 'site' || !provider || !session) return refuse('This storage cannot be signed in to here.')
      return deps.sites.frames.window({ url: provider.signInUrl, domains: provider.domains, jar: entry.jar })
        .then(window => session.signIn(window), () => false)
    },
    linkFolder: async (id, handle) => {
      await deps.handles.set(id, handle)
      deps.changed?.()
    },
    allow: async id => {
      const allowed = await deps.handles.request(id)
      if (allowed) deps.changed?.()
      return allowed
    },
  }
}
