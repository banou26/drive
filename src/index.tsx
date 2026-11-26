import './stream-guard'

import { Global } from '@emotion/react'
import { createRoot } from 'react-dom/client'

import { createLocalHandleStore } from './drive/adapters'
import { createDefaultBackend } from './drive/backend'
import { DriveContext } from './drive/hooks'
import { createStorageRouter } from './drive/storage-router'
import { createDriveStore } from './drive/store'
import { createUploadQueue } from './drive/upload-queue'
import { Router } from './router'
import { globalThemeCss } from './theme'

const start = async () => {
  const backend = await createDefaultBackend()
  const handleStore = createLocalHandleStore()
  const router = createStorageRouter(backend, { handleStore })
  const store = createDriveStore(backend, { router, handleStore })
  const queue = createUploadQueue(backend, store, { router })
  void store.init()

  if (import.meta.env.VITE_DRIVE_MOCK === '1' && typeof globalThis !== 'undefined') {
    const mock = (globalThis as { __driveMock?: Record<string, unknown> }).__driveMock
    if (mock) {
      mock.handleStore = handleStore
      mock.router = router
    }
  }

  const root = document.createElement('div')
  root.id = 'drive-root'
  document.body.appendChild(root)

  createRoot(root).render(
    <DriveContext.Provider value={{ backend, router, handleStore, store, queue }}>
      <Global styles={globalThemeCss} />
      <Router />
    </DriveContext.Provider>,
  )
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {})
  })
}

void start()
