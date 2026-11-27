import { Global } from '@emotion/react'
import { createRoot } from 'react-dom/client'

import { loadPlatform } from './platform'
import SharePage from './ui/share-page/share-page'
import { globalThemeCss } from './ui/theme'

/** The page a share link opens. It reads one stored object and builds no account, session or library. */
const startShare = async () => {
  const { platform } = await loadPlatform()
  const root = document.createElement('div')
  root.id = 'drive-root'
  document.body.appendChild(root)
  createRoot(root).render(
    <>
      <Global styles={globalThemeCss} />
      <SharePage objects={platform.objects} />
    </>,
  )
}

export default startShare
