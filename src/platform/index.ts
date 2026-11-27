import type { SiteProvider } from '../backends/site/agent'
import type { Platform } from './port'

import { PROVIDERS } from '../backends/site/providers'

/** The platform, and the services a site storage can be in, both from the test fake in the test build. */
export const loadPlatform = async (): Promise<{ platform: Platform, providers: ReadonlyMap<string, SiteProvider> }> => {
  if (import.meta.env.VITE_DRIVE_MOCK !== '1') return { platform: (await import('./fkn')).createFknPlatform(), providers: PROVIDERS }
  const fake = await import('../../tests/fake/browser')
  return { platform: await fake.createBrowserPlatform(), providers: fake.PROVIDERS }
}
