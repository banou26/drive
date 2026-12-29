import type { App } from './app/app'
import type { Platform } from './platform/port'

import { startApp } from './app/browser'
import { loadPlatform } from './platform'

/** Both pages make the same pictures on upload. Only a visible tab can open a service's page. */
export const startDrive = async (render?: (app: App, mount: Platform['packages']['mount']) => void) => {
  const { platform, providers } = await loadPlatform()
  if (!render && !await platform.background.running()) return
  const app = startApp(platform, (file, options) => import('./ui/viewer/video-frames').then(module => module.videoFrames(file, options)),
    render ? providers : undefined)
  if (import.meta.env.VITE_DRIVE_MOCK === '1') Object.assign(globalThis, { __driveApp: app })
  render?.(app, platform.packages.mount)
}
