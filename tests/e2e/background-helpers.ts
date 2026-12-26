import type { BrowserContext } from '@playwright/test'
import type { App } from '../../src/app/app'
import type { Platform } from '../../src/platform/port'

import { expect } from './fixture'

export const enableBackground = async (context: BrowserContext) => {
  await context.addInitScript(() => {
    const fake = window as { __background?: Platform['background'] }
    fake.__background = {
      supported: () => true,
      running: async () => true,
      start: async () => 'granted',
      stop: async () => {},
    }
  })
}

export const openBackground = async (context: BrowserContext) => {
  const hidden = await context.newPage()
  await hidden.goto('/background#fkn-background')
  await hidden.waitForFunction(() => (window as unknown as { __driveApp: App }).__driveApp?.state().session?.library.status() === 'ready')
  await expect(hidden.locator('#drive-root')).toHaveCount(0)
  return hidden
}
