import type { App } from '../app/app'
import type { Session } from '../app/session'
import type { Platform } from '../platform/port'

import { createContext, useContext, useSyncExternalStore } from 'react'

export const AppContext = createContext<App | null>(null)

export const SessionContext = createContext<Session | null>(null)

/** How a page runs a widget of another FKN app. Without it none starts. */
export const MountContext = createContext<Platform['packages']['mount']>(() => Promise.reject(new Error('Nothing is mounted here.')))

export const useApp = (): App => {
  const app = useContext(AppContext)
  if (!app) throw new Error('useApp needs an AppContext.')
  return app
}

export const useAppState = () => {
  const app = useApp()
  return useSyncExternalStore(app.subscribe, app.state)
}

/** The signed-in session. Only screens drawn inside the shell call it. */
export const useSession = (): Session => {
  const session = useContext(SessionContext)
  if (!session) throw new Error('useSession needs a SessionContext.')
  return session
}

export const useLibrary = () => {
  const { library } = useSession()
  return {
    view: useSyncExternalStore(library.subscribe, library.view),
    status: useSyncExternalStore(library.subscribe, library.status),
    problem: useSyncExternalStore(library.subscribe, library.problem),
  }
}

export const useUploads = () => {
  const { uploads } = useSession()
  return useSyncExternalStore(uploads.subscribe, uploads.view)
}

export const useQuota = () => {
  const { quota } = useSession()
  return useSyncExternalStore(quota.subscribe, quota.get)
}

export const useCrawl = () => {
  const { crawl } = useSession()
  return useSyncExternalStore(crawl.subscribe, crawl.view)
}

export const useProviderUpdates = () => {
  const { providers } = useSession()
  return useSyncExternalStore(providers.subscribe, providers.view)
}

export const useReconcileActive = () => {
  const { reconciler } = useSession()
  return useSyncExternalStore(reconciler.subscribeActive, reconciler.activeView)
}
