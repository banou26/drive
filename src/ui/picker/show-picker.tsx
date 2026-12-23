import type { Link } from '../../app/attaching'
import type { Platform } from '../../platform/port'

import { Global } from '@emotion/react'
import { createRoot } from 'react-dom/client'

import { followAccount } from '../../app/follow'
import { createPicking } from '../../app/picking'
import { browserChannel, browserLocks, keepSynced } from '../../library/browser'
import { applyTheme, globalThemeCss } from '../theme'
import PickerRoot from './picker-root'

/** What the app that shows the picker gives it. */
export type PickerHost = {
  theme: { mode: 'light' | 'dark' }
  /** How many links it still takes. */
  max: number
  /** Takes all of them or none, and may take this page away before it answers. */
  attach: (links: Link[]) => Promise<boolean>
  cancel: () => unknown
}

/** Fills this document with the picker, for as long as the document lives. */
export const showPicker = (platform: Pick<Platform, 'account' | 'files' | 'objects'>, { theme, ...host }: PickerHost) => {
  applyTheme(theme.mode)
  document.documentElement.lang = 'en'
  const app = followAccount(platform, account => createPicking({ platform, account, channel: browserChannel, locks: browserLocks }))
  keepSynced(app.sync)
  const root = document.createElement('div')
  root.id = 'drive-root'
  document.body.replaceChildren(root)
  createRoot(root).render(
    <>
      <Global styles={globalThemeCss} />
      <PickerRoot app={app} {...host} />
    </>,
  )
}
