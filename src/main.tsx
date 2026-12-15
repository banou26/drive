import type { ToWorker } from './sw/protocol'

import { Global } from '@emotion/react'
import { createRoot } from 'react-dom/client'

import { startApp } from './app/browser'
import { loadPlatform } from './platform'
import { mayReload } from './reload-guard'
import { site } from './site'
import { AppContext } from './ui/context'
import Root from './ui/root'
import { applyTheme, getThemePref, globalThemeCss } from './ui/theme'

const link = (rel: string, href: string) => document.head.append(Object.assign(document.createElement('link'), { rel, href }))
link('manifest', `/${site}.webmanifest`)
link('icon', `/${site}.svg`)

const session = () => {
  try {
    return window.sessionStorage
  } catch {
    return undefined
  }
}

window.addEventListener('vite:preloadError', () => {
  if (mayReload(session(), location.pathname, Date.now())) window.location.reload()
})

if ('serviceWorker' in navigator) {
  const workers = navigator.serviceWorker
  workers.register('/sw.js', { updateViaCache: 'none' }).then(registration => {
    // A reload can leave the page uncontrolled even though the worker is active. Activation won't run again.
    if (!workers.controller) registration.active?.postMessage({ type: 'claim' } satisfies ToWorker)
  }).catch(() => {})
}

applyTheme(getThemePref())

const start = async () => {
  const { platform, providers } = await loadPlatform()
  const app = startApp(platform, providers, (file, options) => import('./ui/viewer/video-frames').then(module => module.videoFrames(file, options)))
  if (import.meta.env.VITE_DRIVE_MOCK === '1') Object.assign(globalThis, { __driveApp: app })
  const root = document.createElement('div')
  root.id = 'drive-root'
  document.body.appendChild(root)
  createRoot(root).render(
    <AppContext.Provider value={app}>
      <Global styles={globalThemeCss} />
      <Root />
    </AppContext.Provider>,
  )
}

if (location.pathname.startsWith('/s/')) void import('./share').then(module => module.default())
else void start()
