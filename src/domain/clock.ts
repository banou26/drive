import type { Stamp } from './types'

const COUNTER_LIMIT = 36 ** 4

/** Any time in ms that a `Date` can hold, also before 1970. */
export const isTime = (value: number | undefined): value is number => Number.isSafeInteger(value) && Math.abs(value as number) <= 8.64e15

export type Clock = {
  next: (wall: number) => Stamp
  observe: (stamp: Stamp) => void
}

const format = (ms: number, counter: number, writer: string): Stamp =>
  `${String(ms).padStart(15, '0')}${counter.toString(36).padStart(4, '0')}${writer}`

/** The time that a stamp was made at, by the clock of its writer. */
export const msOf = (stamp: Stamp): number => Number(stamp.slice(0, 15))

/** Stamps are `<ms as 15 digits><counter as 4 base36 digits><writer>`, so string order is (ms, counter, writer) order. */
export const createClock = (writer: string): Clock => {
  let ms = 0
  let counter = -1
  return {
    next: wall => {
      if (Math.floor(wall) > ms) {
        ms = Math.floor(wall)
        counter = 0
      } else {
        counter++
      }
      if (counter >= COUNTER_LIMIT) {
        ms++
        counter = 0
      }
      return format(ms, counter, writer)
    },
    observe: stamp => {
      const seenMs = msOf(stamp)
      const seenCounter = parseInt(stamp.slice(15, 19), 36)
      if (seenMs > ms || (seenMs === ms && seenCounter > counter)) {
        ms = seenMs
        counter = seenCounter
      }
    },
  }
}

export const newWriterId = (): string =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(12))))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
