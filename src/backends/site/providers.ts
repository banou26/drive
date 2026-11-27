import type { SiteProvider } from './agent'

export const PROVIDERS: ReadonlyMap<string, SiteProvider> = new Map()

export const providerOf = (id: string): SiteProvider | null => PROVIDERS.get(id) ?? null
