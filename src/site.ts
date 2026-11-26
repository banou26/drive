export type Site = 'drive' | 'photos'

const SITE_HOST = /^(drive|photos)\.(fkn\.app|localhost)$/

/** Whether a host is one of the app's own, on fkn.app or `localhost`. A pages.dev preview or a test server is not. */
export const isSiteHost = (hostname: string): boolean => SITE_HOST.test(hostname)

/**
 * The site an address serves: photos.fkn.app and `photos.localhost` are `photos`, everything else `drive`.
 * `override` (the `?site=` query, for previews and tests) is honoured only off the app's own hosts.
 */
export const siteOf = (hostname: string, override?: string | null): Site => {
  const label = hostname.match(SITE_HOST)?.[1]
  if (label) return label as Site
  return override === 'photos' ? 'photos' : 'drive'
}

const OVERRIDE_KEY = 'drive:site'

const readOverride = (): string | null => {
  if (!globalThis.location || isSiteHost(globalThis.location.hostname)) return null
  try {
    const asked = new URLSearchParams(globalThis.location.search).get('site')
    if (asked) globalThis.sessionStorage?.setItem(OVERRIDE_KEY, asked)
    return asked ?? globalThis.sessionStorage?.getItem(OVERRIDE_KEY) ?? null
  } catch {
    return null
  }
}

export const site: Site = siteOf(globalThis.location?.hostname ?? '', readOverride())

export type Section = 'files' | 'photos' | 'albums' | 'shared' | 'trash' | 'storage'

/** The rail's order per site. The first section that has a screen is the site's home. */
export const SECTIONS: Record<Site, readonly Section[]> = {
  drive: ['files', 'photos', 'albums', 'shared', 'trash', 'storage'],
  photos: ['photos', 'albums', 'files', 'shared', 'trash', 'storage'],
}

export const SITE_NAME: Record<Site, string> = { drive: 'Drive', photos: 'Photos' }
