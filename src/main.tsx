import type { App } from './app/app'
import type { ToWorker } from './sw/protocol'

import { Global } from '@emotion/react'
import { createRoot } from 'react-dom/client'

import { mayReload } from './reload-guard'
import { site } from './site'
import { startDrive } from './start'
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

const render = (app: App) => {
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
else void startDrive(render)
