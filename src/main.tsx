import { Global } from '@emotion/react'
import { createRoot } from 'react-dom/client'

import { loadPlatform } from './platform'
import App from './ui/app'
import { globalThemeCss } from './ui/theme'

window.addEventListener('vite:preloadError', () => window.location.reload())

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {})
}

const start = async () => {
  const platform = await loadPlatform()
  const root = document.createElement('div')
  root.id = 'drive-root'
  document.body.appendChild(root)
  createRoot(root).render(
    <>
      <Global styles={globalThemeCss} />
      <App platform={platform} />
    </>,
  )
}

void start()
