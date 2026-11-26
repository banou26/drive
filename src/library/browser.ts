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

export const browserLocks: Locks = {
  tryRun: (name, run) =>
    navigator.locks.request(name, { ifAvailable: true }, lock => (lock ? run() : null)),
}
