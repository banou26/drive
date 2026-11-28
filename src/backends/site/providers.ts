import type { SiteProvider } from './agent'

import { GOOGLE_DRIVE } from './google'
import { ONEDRIVE } from './onedrive'

export const PROVIDERS: ReadonlyMap<string, SiteProvider> = new Map([
  [GOOGLE_DRIVE.id, GOOGLE_DRIVE],
  [ONEDRIVE.id, ONEDRIVE],
])
