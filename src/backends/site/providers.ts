import type { SiteProvider } from './agent'

import { GOOGLE_DRIVE } from './google'

export const PROVIDERS: ReadonlyMap<string, SiteProvider> = new Map([[GOOGLE_DRIVE.id, GOOGLE_DRIVE]])
