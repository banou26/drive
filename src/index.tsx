import './stream-guard'

import { Global } from '@emotion/react'
import { createRoot } from 'react-dom/client'

import { createDefaultBackend } from './drive/backend'
import { DriveContext } from './drive/hooks'
import { createDriveStore } from './drive/store'
import { createUploadQueue } from './drive/upload-queue'
import { Router } from './router'
import { globalThemeCss } from './theme'

const start = async () => {
  const backend = await createDefaultBackend()
  const store = createDriveStore(backend)
  const queue = createUploadQueue(backend, store)
  void store.init()

  const root = document.createElement('div')
  root.id = 'drive-root'
  document.body.appendChild(root)

  createRoot(root).render(
    <DriveContext.Provider value={{ backend, store, queue }}>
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
