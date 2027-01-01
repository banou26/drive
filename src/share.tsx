import { Global } from '@emotion/react'
import { createRoot } from 'react-dom/client'

import { watchPendingLaunch } from './ui/shell/launch-queue'
import { loadPlatform } from './platform'
import { MountContext } from './ui/context'
import SharePage from './ui/share-page/share-page'
import { globalThemeCss } from './ui/theme'

/** The page a share link opens. It reads one stored object and builds no account, session or library unless files are launched into it. */
const startShare = async (onLaunch?: () => void) => {
  let left = false
  let stop = () => {}
  let mounted: ReturnType<typeof createRoot> | null = null
  let container: HTMLDivElement | null = null
  const leave = () => {
    if (left) return
    left = true
    stop()
    mounted?.unmount()
    mounted = null
    container?.remove()
    container = null
    onLaunch?.()
  }
  if (onLaunch && window.launchQueue) stop = watchPendingLaunch(window.launchQueue, leave)
  if (left) {
    stop()
    return
  }
  const { platform } = await loadPlatform()
  if (left) return
  container = document.createElement('div')
  container.id = 'drive-root'
  document.body.appendChild(container)
  mounted = createRoot(container)
  mounted.render(
    <MountContext.Provider value={platform.packages.mount}>
      <Global styles={globalThemeCss} />
      <SharePage objects={platform.objects} />
    </MountContext.Provider>,
  )
}

export default startShare
