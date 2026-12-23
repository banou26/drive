import type { Channel, Locks } from './library'

export const browserChannel = (libraryId: string): Channel => {
  const channel = new BroadcastChannel(`drive:ops:${libraryId}`)
  return {
    post: ops => channel.postMessage(ops),
    listen: receive => {
      const onMessage = (event: MessageEvent<unknown>) => receive(event.data)
      channel.addEventListener('message', onMessage)
      return () => {
        channel.removeEventListener('message', onMessage)
        channel.close()
      }
    },
  }
}

const SYNC_MS = 30_000

/** Runs `sync` once the page is seen again or back online, and now and then while it is seen: nothing tells it what other devices store. */
export const keepSynced = (sync: () => Promise<unknown>) => {
  const run = () => void sync().catch(() => {})
  const runSeen = () => {
    if (document.visibilityState === 'visible') run()
  }
  document.addEventListener('visibilitychange', runSeen)
  window.addEventListener('online', run)
  setInterval(runSeen, SYNC_MS)
}

export const browserLocks: Locks = {
  tryRun: (name, run) =>
    navigator.locks.request(name, { ifAvailable: true }, lock => (lock ? run() : null)),
}
