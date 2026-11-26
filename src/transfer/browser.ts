import type { Presence } from './uploads'

const lockName = (tabId: string) => `drive:tab:${tabId}`

/** Tabs alive per Web Locks: each holds a lock named after it until it closes. Without Web Locks, no other tab is. */
export const browserPresence = (): Presence => {
  const locks = globalThis.navigator?.locks
  if (!locks) return { hold: () => {}, alive: async () => false }
  return {
    hold: tabId => {
      void locks.request(lockName(tabId), () => new Promise<never>(() => {})).catch(() => {})
    },
    alive: async tabId => {
      const { held = [] } = await locks.query()
      return held.some(lock => lock.name === lockName(tabId))
    },
  }
}
