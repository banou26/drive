import type { Platform } from '../platform/port'
import type { App } from './app'

import { createIdbLocalHandles } from '../backends/local-handles'
import { browserChannel, browserLocks } from '../library/browser'
import { createMediaWorker } from '../media/client'
import { browserPresence } from '../transfer/browser'
import { createIdbJobStore } from '../transfer/journal'
import { createApp } from './app'

const SYNC_MS = 30_000

/** The one place the app meets the DOM: tab identity, cross-tab delivery, and when to sync. */
export const startApp = (platform: Platform): App => {
  const app = createApp(platform, {
    now: Date.now,
    origin: location.origin,
    tabId: crypto.randomUUID(),
    channel: 'BroadcastChannel' in globalThis ? browserChannel : undefined,
    locks: navigator.locks ? browserLocks : undefined,
    presence: browserPresence(),
    jobs: createIdbJobStore,
    handles: createIdbLocalHandles,
    media: createMediaWorker(),
  })
  const visible = () => document.visibilityState === 'visible'
  const sync = () => void app.sync().catch(() => {})
  document.addEventListener('visibilitychange', () => {
    if (visible()) sync()
  })
  window.addEventListener('online', sync)
  setInterval(() => {
    if (visible()) sync()
  }, SYNC_MS)
  window.addEventListener('beforeunload', event => {
    const session = app.state().session
    if (session && (session.library.pending() || session.uploads.busy())) event.preventDefault()
  })
  return app
}
