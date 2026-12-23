import type { Content, Replica } from '../domain/types'
import type { Backend, ByteSource } from './port'

import { createSha256 } from '../crypto/sha256'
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

const replaced = () => platformError('not-found', 'Another file has taken the place of this copy.')

const openFirst = async (
  backends: ReadonlyMap<string, Backend>,
  content: Content,
  signal?: AbortSignal,
  health?: Health,
  isWhole = false,
): Promise<ByteSource & { replica: Replica }> => {
  let failure: unknown = platformError('not-found', 'No stored copy of this content can be reached.')
  for (const replica of readOrder(content, health)) {
    const backend = backends.get(replica.backendId)
    if (!backend) continue
    const fail = () => health?.mark(replica.backendId)
    try {
      if (isWhole && !replica.encrypted && await backend.isThere?.(replica) === false) throw replaced()
      const source = await backend.open(replica, replica.key ?? content.key, signal)
      return { replica, size: source.size, read: (start, end, read) => (health ? watched(source.read(start, end, read), fail, read) : source.read(start, end, read)) }
    } catch (error) {
      if (!signal?.aborted) fail()
      failure = error
    }
  }
  throw failure
}

/** Opens the first replica that opens, in `readOrder`, skipping backends this session does not have. A failure marks `health`. */
export const openContent = async (
  backends: ReadonlyMap<string, Backend>,
  content: Content,
  signal?: AbortSignal,
  health?: Health,
): Promise<ByteSource> => openFirst(backends, content, signal, health)

/**
 * A content for a new copy of it: the copy it comes from, and `whole` for all its bytes. What lies at the place of a
 * readable copy can be another file by now, and a folder on this device another one than that of the device which made the
 * copy. One of another size is passed over. Else that stream fails before its end, while `read` does not tell.
 */
export const readWhole = async (
  backends: ReadonlyMap<string, Backend>,
  content: Content,
  health?: Health,
): Promise<ByteSource & { replica: Replica, whole: () => ReadableStream<Uint8Array> }> => {
  const { replica, size, read } = await openFirst(backends, content, undefined, health, true)
  const whole = () => {
    if (replica.encrypted) return read(0, size)
    const hash = createSha256()
    let left = size
    const check = (isWhole: boolean) => {
      if (!isWhole) throw replaced()
    }
    return read(0, size).pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform: async (chunk, controller) => {
        hash.update(chunk)
        left -= chunk.length
        // Without a hash the size is looked at again: a file that has grown meanwhile has more than these bytes.
        check(left > 0 || (content.sha256 ? hash.digest() === content.sha256 : await backends.get(replica.backendId)?.isThere?.(replica) !== false))
        controller.enqueue(chunk)
      },
      flush: () => check(left === 0),
    }))
  }
  return { replica, size, read, whole }
}
