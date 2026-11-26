import type { BackendConfig } from '../domain/types'
import type { Platform } from '../platform/port'

import { rawError } from './raw'

/** A presigned url is signed for the start of a 5 minute window, so one read asked again inside it is the same request. */
export const PRESIGN_WINDOW_MS = 5 * 60 * 1000
/** Seconds a presigned url stays valid: at least 10 minutes after it is made. */
export const PRESIGN_VALIDITY = 15 * 60

export const presignTime = (now: number): number => now - (now % PRESIGN_WINDOW_MS)

export type RelayRead = (
  direct: () => Promise<Response>,
  presign: (signedAt: number, expires: number) => Promise<string>,
  range: string,
  signal?: AbortSignal,
) => Promise<Response>

/**
 * The one way bytes of an external backend reach the FKN relay. Every GET goes from the browser first. Only for an
 * S3 backend, and only once its direct GET rejected `blocked`, the same GET is made by the relay as a presigned url
 * with nothing but `range` beside it: no credential, no Authorization header, no write, list or head, and never
 * WebDAV. A readable S3 backend's bytes pass through the relay in the clear, which the privacy page says.
 * After one such refusal the backend's reads go to the relay first.
 * Do not add a nonce or a cache-busting header: the relay caches every request, and one range asked again inside a
 * presign window is meant to be answered from that cache.
 */
export const createRelayRead = (config: Pick<BackendConfig, 'kind'>, relay: Platform['relay'] | null, now = Date.now): RelayRead => {
  const allowed = config.kind === 's3' ? relay : null
  let blocked = false
  return async (direct, presign, range, signal) => {
    if (!allowed || !blocked) {
      try {
        return await direct()
      } catch (error) {
        if (!allowed || (error as { code?: unknown }).code !== 'blocked') throw error
        blocked = true
      }
    }
    const url = await presign(presignTime(now()), PRESIGN_VALIDITY)
    return allowed.fetch(url, { headers: { range }, signal }).catch((error: unknown) => {
      if (signal?.aborted) throw signal.reason
      throw rawError('unavailable', `The relay could not read the object: ${String(error)}`)
    })
  }
}
