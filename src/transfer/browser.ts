import type { Presence } from './uploads'

export const lockName = (tabId: string) => `drive:tab:${tabId}`

/** Tabs alive per Web Locks: each holds a lock named after it until it closes. Without Web Locks, no other tab is. */
export const browserPresence = (): Presence => {
  const locks = globalThis.navigator?.locks
  if (!locks) return { hold: () => {}, alive: async () => false }
  return {
    hold: tabId => {
      const here = Promise.withResolvers<boolean>()
      const gone = Promise.withResolvers<void>()
      void locks.request(lockName(tabId), () => {
        here.resolve(true)
        return gone.promise
      }).catch(() => here.resolve(false))
      return { ready: here.promise, release: gone.resolve }
    },
    alive: async tabId => {
      const { held = [] } = await locks.query()
      return held.some(lock => lock.name === lockName(tabId) && lock.mode === 'exclusive')
    },
  }
}
