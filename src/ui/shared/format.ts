const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']

export const itemsText = (count: number): string => `${count} ${count === 1 ? 'item' : 'items'}`

export const forGood = (count: number): string => `${itemsText(count)} will be deleted for good.`

const round = (value: number) => Number(value.toFixed(value < 10 ? 1 : 0))

/** A byte count in decimal units, as the platform counts its quota: one decimal under 10, none above. */
export const formatSize = (bytes: number): string => {
  let value = Math.max(0, bytes)
  let unit = 0
  while (unit < UNITS.length - 1 && (unit === 0 ? value >= 1000 : round(value) >= 1000)) {
    value /= 1000
    unit++
  }
  return `${unit === 0 ? Math.round(value) : round(value)} ${UNITS[unit]}`
}

export type DateOptions = { locale?: string, timeZone?: string }

const formatters = new Map<string, Intl.DateTimeFormat>()

const formatter = (options: Intl.DateTimeFormatOptions, { locale, timeZone }: DateOptions) => {
  const key = JSON.stringify([options, locale, timeZone])
  let made = formatters.get(key)
  if (!made) {
    made = new Intl.DateTimeFormat(locale, { ...options, timeZone })
    formatters.set(key, made)
  }
  return made
}

const DAY = { year: 'numeric', month: 'numeric', day: 'numeric' } as const

/** The time for today, the day and month for this year, the full date otherwise. */
export const formatDate = (at: number, now: number, options: DateOptions = {}): string => {
  const day = formatter(DAY, options)
  if (day.format(at) === day.format(now)) return formatter({ hour: 'numeric', minute: '2-digit' }, options).format(at)
  const year = formatter({ year: 'numeric' }, options)
  if (year.format(at) === year.format(now)) return formatter({ month: 'short', day: 'numeric' }, options).format(at)
  return formatter({ year: 'numeric', month: 'short', day: 'numeric' }, options).format(at)
}

/** "340 items · Nov 27, 2026": how many files a link lists and the day it was made. */
export const linkSummary = (count: number, madeAt: number, options: DateOptions = {}): string =>
  `${itemsText(count)} · ${formatter({ year: 'numeric', month: 'short', day: 'numeric' }, options).format(madeAt)}`

/** What the share window says of a live link that tells where photos were taken. */
export const PLACES_INCLUDED = 'Includes places'
