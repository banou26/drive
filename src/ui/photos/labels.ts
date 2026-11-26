const DAY = 86_400_000
const MINUTE = 60_000

const dayFormat = new Map<string, Intl.DateTimeFormat>()

const format = (options: Intl.DateTimeFormatOptions, locale?: string) => {
  const key = JSON.stringify([options, locale])
  let made = dayFormat.get(key)
  if (!made) {
    made = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' })
    dayFormat.set(key, made)
  }
  return made
}

const atOf = (day: string) => Date.parse(`${day}T00:00:00Z`)

/** The `YYYY-MM-DD` it is at `now` in `zone`, minutes east of UTC. */
export const dayAt = (now: number, zone: number): string => new Date(now + zone * MINUTE).toISOString().slice(0, 10)

/** This device's zone, minutes east of UTC. */
export const deviceZone = (now = Date.now()): number => -new Date(now).getTimezoneOffset()

/** "Today", "Yesterday", the weekday and date within the year of `today`, else the full date. */
export const dayLabel = (day: string, today: string, locale?: string): string => {
  const at = atOf(day)
  if (Number.isNaN(at)) return ''
  if (day === today) return 'Today'
  if (at === atOf(today) - DAY) return 'Yesterday'
  if (day.slice(0, 4) === today.slice(0, 4)) return format({ weekday: 'short', month: 'short', day: 'numeric' }, locale).format(at)
  return format({ month: 'short', day: 'numeric', year: 'numeric' }, locale).format(at)
}

/** "Nov 2024" for a `YYYY-MM`. */
export const monthLabel = (month: string, locale?: string): string => {
  const at = atOf(`${month}-01`)
  return Number.isNaN(at) ? '' : format({ month: 'short', year: 'numeric' }, locale).format(at)
}

const two = (value: number) => String(value).padStart(2, '0')

/** "0:42", "12:05", "1:02:03". */
export const durationText = (ms: number): string => {
  const total = Math.max(0, Math.round(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds)}` : `${minutes}:${two(seconds)}`
}
