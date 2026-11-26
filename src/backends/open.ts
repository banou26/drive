import type { Content } from '../domain/types'
import type { Backend, ByteSource } from './port'

import { platformError } from '../platform/port'

/** Opens the first replica that opens, in the content's order, skipping backends this session does not have. */
export const openContent = async (
  backends: ReadonlyMap<string, Backend>,
  content: Content,
  signal?: AbortSignal,
): Promise<ByteSource> => {
  let failure: unknown = platformError('not-found', 'No stored copy of this content can be reached.')
  for (const replica of content.replicas) {
    const backend = backends.get(replica.backendId)
    if (!backend) continue
    try {
      return await backend.open(replica, replica.key ?? content.key, signal)
    } catch (error) {
      failure = error
    }
  }
  throw failure
}
