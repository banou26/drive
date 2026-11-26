import { createContext, useContext, useSyncExternalStore } from 'react'

import type { LocalHandleStore } from './adapters'
import type { StorageRouter } from './storage-router'
import type { DriveSnapshot, DriveStore } from './store'
import type { DriveBackend } from './types'
import type { UploadQueue, UploadQueueSnapshot } from './upload-queue'

export type DriveServices = {
  backend: DriveBackend
  router: StorageRouter
  handleStore: LocalHandleStore
  store: DriveStore
  queue: UploadQueue
}

export const DriveContext = createContext<DriveServices | null>(null)

export const useDrive = (): DriveServices => {
  const ctx = useContext(DriveContext)
  if (!ctx) throw new Error('DriveContext is missing')
  return ctx
}

export const useDriveSnapshot = (): DriveSnapshot => {
  const { store } = useDrive()
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}

export const useUploadSnapshot = (): UploadQueueSnapshot => {
  const { queue } = useDrive()
  return useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getSnapshot)
}
