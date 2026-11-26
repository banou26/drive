import type { Section, Site } from '../site'

import { SECTIONS } from '../site'

type Registered = Partial<Record<Section, unknown>>

/** The site's sections that have a screen, in the site's order. */
export const railOf = (site: Site, screens: Registered): Section[] =>
  SECTIONS[site].filter(section => screens[section] !== undefined)

/** The first of `railOf`, where `/` leads. */
export const homeOf = (site: Site, screens: Registered): Section => railOf(site, screens)[0] ?? 'files'
