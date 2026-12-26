import type { SiteProvider } from '../backends/site/agent'
import type { Seen } from '../backends/site/session'
import type { Platform } from '../platform/port'
import type { VideoFrames } from '../transfer/video-thumbs'
import type { App } from './app'

import { createIdbLocalHandles } from '../backends/local-handles'
import { clearSpool } from '../backends/raw/spool'
import { browserChannel, browserLocks, keepSynced, pageChannel } from '../library/browser'
import { createMediaWorker } from '../media/client'
import { browserPresence } from '../transfer/browser'
import { browserUploads } from '../transfer/browser-uploads'
import { createIdbJobStore } from '../transfer/journal'
import { createApp } from './app'

let frames: HTMLDivElement | null = null

/** A new iframe on every call, in one container kept off screen at the end of the body, where a site's page is attached. */
const mount = () => {
  if (!frames?.isConnected) {
    frames = document.createElement('div')
    frames.setAttribute('aria-hidden', 'true')
    frames.tabIndex = -1
    frames.style.cssText = 'position: fixed; top: 0; left: -10px; width: 1px; height: 1px; overflow: hidden'
    document.body.append(frames)
  }
  const iframe = document.createElement('iframe')
  iframe.tabIndex = -1
  iframe.style.cssText = 'width: 1px; height: 1px; border: 0'
  frames.append(iframe)
  return iframe
}

/** One flag per site storage in this browser: that the person signed in to it here before. */
const seen = (backendId: string): Seen => {
  const key = `drive:site:${backendId}`
  return {
    get: () => {
      try {
        return localStorage.getItem(key) === '1'
      } catch {
        return false
      }
    },
    set: () => {
      try {
        localStorage.setItem(key, '1')
      } catch {}
    },
  }
}

const SEED_KEY = 'drive:seed'

/** What the names of second copies are made from. They have to differ from those of other devices, not from one visit to the next. */
const seed = (): string => {
  try {
    const kept = localStorage.getItem(SEED_KEY) ?? crypto.randomUUID()
    localStorage.setItem(SEED_KEY, kept)
    return kept
  } catch {
    return crypto.randomUUID()
  }
}

/** The one place the app meets the DOM: tab identity, cross-tab delivery, and when to sync. */
export const startApp = (platform: Platform, videoFrames: VideoFrames, providers?: ReadonlyMap<string, SiteProvider>): App => {
  const app = createApp(platform, {
    now: Date.now,
    origin: location.origin,
    channel: 'BroadcastChannel' in globalThis ? browserChannel : undefined,
    locks: navigator.locks ? browserLocks : undefined,
    presence: browserPresence(),
    uploads: options => browserUploads(options, !providers),
    jobs: createIdbJobStore,
    handles: createIdbLocalHandles,
    folderChannel: 'BroadcastChannel' in globalThis ? libraryId => pageChannel(`drive:folders:${libraryId}`) : undefined,
    media: createMediaWorker(),
    seed: seed(),
    frames: videoFrames,
    ...(providers ? { providers, mount, seen } : { inBackground: true }),
  })
  keepSynced(app.sync, providers ? undefined : () => {
    const session = app.state().session
    return !!session && (session.library.status() !== 'ready' || session.busy())
  })
  void clearSpool()
  if (providers) window.addEventListener('beforeunload', event => {
    if (app.state().session?.busy()) event.preventDefault()
  })
  return app
}
