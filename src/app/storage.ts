import type { LocalHandles } from '../backends/local-handles'
import type { TestResult } from '../backends/raw'
import type { SiteDeps } from '../backends/registry'
import type { SiteProvider } from '../backends/site/agent'
import type { SiteSession } from '../backends/site/session'
import type { BackendConfig, BackendEntry, Content, Id, LibraryView } from '../domain/types'
import type { Platform, SignInOutcome } from '../platform/port'
import type { Parts } from '../transfer/purge'

import { SETTINGS_ID } from '../domain/ops'
import { exposure } from '../domain/share-manifest'
import { FKN_BACKEND } from '../domain/types'
import { createMemoryLocalHandles } from '../backends/local-handles'
import { servedProvider, testBackend } from '../backends/registry'
import { PROVIDERS } from '../backends/site/providers'
import { isPack } from '../domain/photos'
import { isAdded, leavingContents, liveContents, targetsOf } from '../transfer/policy'
import { withdraw } from '../transfer/purge'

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
   * Drops every copy on `id` that has a copy on another existing storage. The reconciler removes them.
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
   * Opens the service's sign-in window, so it must be called first thing in a click handler, and resolves how it ended
   * (see the session's `signIn`). Rejects for a storage that is gone or that this build does not serve.
   */
  signIn: (id: Id) => Promise<SignInOutcome>
  /** The folder that a local storage has on this device. */
  folder: (id: Id) => Promise<FileSystemDirectoryHandle | null>
  linkFolder: (id: Id, handle: FileSystemDirectoryHandle) => Promise<void>
  /** Asks the person for access to the folder. Needs a user gesture. */
  allow: (id: Id) => Promise<boolean>
}

const BATCH = 200

const refuse = (message: string, extra: object = {}) => Promise.reject(Object.assign(new Error(message), extra))

export const createStorage = (parts: Parts, deps: {
  relay: Platform['relay']
  handles: LocalHandles
  sites?: SiteDeps
  /** Whether a folder is, holds or lies in one that is kept like Drive: copies there would come back as new files. */
  isKept?: (handle: FileSystemDirectoryHandle) => Promise<boolean>
  /** The session of a site backend on this tab. */
  site?: (id: Id) => SiteSession | null
  /** Called when a folder becomes usable, so the copies it wants can be made. */
  changed?: () => void
  /** Called when a storage finishes sign-in or gets folder access on this device. */
  onReady?: (id: Id) => void
  onRemoved?: (id: Id) => void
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
    remove: async id => {
      const copiesIn = (view: LibraryView) => [...view.contents.values()]
        .flatMap(content => content.replicas.filter(({ backendId }) => backendId === id).map(({ backendId: _here, ...copy }) => ({ content, copy })))
      /** Those that a file needs since it has none elsewhere. A pack does not count: its pictures are made again from the photos. */
      const neededIn = (view: LibraryView) => {
        const isElsewhere = ({ replicas }: Content) => replicas.some(({ backendId }) => backendId !== id && isAdded(view, backendId))
        const keys = new Set(liveContents(view).filter(content => !isPack(content) && !isElsewhere(content)).map(({ key }) => key))
        return copiesIn(view).filter(({ content }) => keys.has(content.key))
      }
      const keep = (needed: ReturnType<typeof copiesIn>) => {
        const count = new Set(needed.map(({ content }) => content.key)).size
        return refuse(`${count} ${count === 1 ? 'file exists' : 'files exist'} only on this storage.`, { count })
      }

      // Another device may have switched off the other copy of a file.
      await library.sync()
      if (library.status() !== 'ready') return refuse('Storage cannot be reached.')
      const view = library.view()
      const entry = view.backends.get(id)
      if (!entry) return
      if (view.storage.primary === id) return refuse('The default storage cannot be removed.')
      const sole = neededIn(view)
      if (sole.length > 0) return keep(sole)
      await library.commit([{ e: 'backend', id, g: 'dead', v: true }])
      deps.onRemoved?.(id)

      // Until that is stored, which takes a night when the device falls asleep, another one can take the other copy of a file
      // or bring a file there. A storage that is gone stays gone, so it is added again for those: its files are still there.
      await library.sync()
      const later = library.view()
      const isSeen = library.status() === 'ready'
      const needed = isSeen ? neededIn(later) : copiesIn(later)
      const again = newId()
      const { id: _id, ...config } = entry
      await library.commit([
        ...(needed.length > 0 ? [{ e: 'backend', id: again, g: 'config', v: { ...config, mirror: false } } as const] : []),
        ...needed.map(({ content, copy }) => ({ e: 'content', id: content.id, g: 'replica', k: again, v: copy }) as const),
        ...copiesIn(later).map(({ content }) => ({ e: 'content', id: content.id, g: 'replica', k: id, v: null }) as const),
      ])
      if (needed.length > 0) return isSeen ? keep(needed) : refuse('Storage cannot be reached.')
    },
    evacuate: async id => {
      const view = library.view()
      if (targetsOf(view).includes(id)) return refuse('This storage is still in use.')
      const leaving = leavingContents(view)
      const linked = exposure(view)
      const held = [...view.contents.values()].filter(content => !leaving.has(content.id) && content.replicas.some(replica => replica.backendId === id))
      const ids = held.map(content => content.id).filter(each => id !== FKN_BACKEND || !linked.has(each))
      let removed = 0
      for (let at = 0; at < ids.length; at += BATCH) removed += await withdraw(parts, id, ids.slice(at, at + BATCH))
      return { removed, kept: held.length - removed }
    },
    test: async (entry, folder) => {
      if (!folder) return testBackend(entry, deps)
      if (await deps.isKept?.(folder)) return { ok: false, reason: 'blocked' }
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
      return session.signIn().then(outcome => {
        if (outcome === 'authed') deps.onReady?.(id)
        return outcome
      })
    },
    folder: deps.handles.get,
    linkFolder: async (id, handle) => {
      if (await deps.isKept?.(handle)) return refuse('Drive uses this folder already.')
      await deps.handles.set(id, handle)
      deps.changed?.()
      deps.onReady?.(id)
    },
    allow: async id => {
      const allowed = await deps.handles.request(id)
      if (allowed) {
        deps.changed?.()
        deps.onReady?.(id)
      }
      return allowed
    },
  }
}
