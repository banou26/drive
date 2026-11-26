import type { Content, Replica } from '../domain/types'
import type { Backend, ByteSource } from './port'

import { FKN_BACKEND } from '../domain/types'
import { platformError } from '../platform/port'

/** Which backends failed an open or a read in the last minute, so the next open tries the others first. */
export type Health = { mark: (backendId: string) => void, failing: (backendId: string) => boolean }

const HEALTH_MS = 60_000

export const createHealth = (now: () => number): Health => {
  const failed = new Map<string, number>()
  return {
    mark: backendId => {
      failed.set(backendId, now())
    },
    failing: backendId => {
      const at = failed.get(backendId)
      return at !== undefined && now() - at < HEALTH_MS
    },
  }
}

/** The replicas in the order reads try them: FKN and encrypted copies before readable ones, and in each group a backend failing lately last. */
export const readOrder = (content: Content, health?: Health): Replica[] => {
  const rank = (replica: Replica) =>
    (replica.backendId === FKN_BACKEND || replica.encrypted ? 0 : 2) + (health?.failing(replica.backendId) ? 1 : 0)
  return [...content.replicas].sort((a, b) => rank(a) - rank(b))
}

const watched = (stream: ReadableStream<Uint8Array>, fail: () => void, signal?: AbortSignal): ReadableStream<Uint8Array> => {
  const reader = stream.getReader()
  return new ReadableStream({
    pull: async controller => {
      const next = await reader.read().catch((error: unknown) => {
        if (!signal?.aborted) fail()
        throw error
      })
      if (next.done) controller.close()
      else controller.enqueue(next.value)
    },
    cancel: reason => reader.cancel(reason),
  })
}

/** Opens the first replica that opens, in `readOrder`, skipping backends this session does not have. A failure marks `health`. */
export const openContent = async (
  backends: ReadonlyMap<string, Backend>,
  content: Content,
  signal?: AbortSignal,
  health?: Health,
): Promise<ByteSource> => {
  let failure: unknown = platformError('not-found', 'No stored copy of this content can be reached.')
  for (const replica of readOrder(content, health)) {
    const backend = backends.get(replica.backendId)
    if (!backend) continue
    const fail = () => health?.mark(replica.backendId)
    try {
      const source = await backend.open(replica, replica.key ?? content.key, signal)
      return health ? { size: source.size, read: (start, end, read) => watched(source.read(start, end, read), fail, read) } : source
    } catch (error) {
      if (!signal?.aborted) fail()
      failure = error
    }
  }
  throw failure
}
