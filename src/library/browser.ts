import type { Channel, Locks } from './library'

/** Between the pages of this origin that open a channel of this name. What they post is not checked. */
export const pageChannel = <T>(name: string) => {
  const channel = new BroadcastChannel(name)
  return {
    post: (message: T) => channel.postMessage(message),
    listen: (receive: (message: T) => void) => {
      const onMessage = (event: MessageEvent<T>) => receive(event.data)
      channel.addEventListener('message', onMessage)
      return () => {
        channel.removeEventListener('message', onMessage)
        channel.close()
      }
    },
  }
}

export const browserChannel = (libraryId: string): Channel => {
  const { post, listen } = pageChannel<unknown>(`drive:ops:${libraryId}`)
  return { post, listen }
}

const SYNC_MS = 30_000

/**
 * Runs `sync` once the page is seen again or back online, and now and then while it is seen or `isBusy`: nothing tells it
 * what other devices store.
 */
export const keepSynced = (sync: () => Promise<unknown>, isBusy = () => false) => {
  const isSeen = () => document.visibilityState === 'visible'
  const run = () => void sync().catch(() => {})
  document.addEventListener('visibilitychange', () => {
    if (isSeen()) run()
  })
  window.addEventListener('online', run)
  setInterval(() => {
    if (isSeen() || isBusy()) run()
  }, SYNC_MS)
}

export const browserLocks: Locks = {
  tryRun: (name, run) =>
    navigator.locks.request(name, { ifAvailable: true }, lock => (lock ? run() : null)),
  run: (name, run) => navigator.locks.request(name, run),
}
