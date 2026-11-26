import type { Platform } from './port'

export const loadPlatform = async (): Promise<Platform> =>
  import.meta.env.VITE_DRIVE_MOCK === '1'
    ? (await import('../../tests/fake/browser')).createBrowserPlatform()
    : (await import('./fkn')).createFknPlatform()
