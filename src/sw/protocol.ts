import type { InlineType } from '../domain/sniff'

export const DOWNLOAD_PREFIX = '/__dl/'
export const MEDIA_PREFIX = '/__media/'

/**
 * How a page serves bytes through the worker. The worker holds no key and no file: for every request under a prefix
 * it asks the page that opened the token, over that token's MessagePort, and streams back what the page sends.
 *
 * Page to worker (`postMessage`, the port transferred with `open`):
 *   open    registers `token`. `dl` answers one request as an attachment named `name`, then forgets the token.
 *           `media` answers any number of ranged requests inline as `mime`, until `close` or the page goes away.
 *   close   forgets `token` and cancels its requests.
 *   claim   connects an uncontrolled page to an already installed worker.
 *   ping    keeps the worker alive while a token is open.
 * Worker to page (on the port):
 *   ready   the token is registered; the page may now use its url.
 *   read    a request began: send bytes `start` up to `end` exclusive (`end` null: to the end).
 *   pull    send one more chunk for that request.
 *   cancel  the request ended early; stop reading.
 * Page to worker (on the port), one per `pull`: chunk (the buffer transferred), end, or error.
 * Worker to a window (`client.postMessage`): `lost`, when a request names a media token the worker does not hold
 * because it was restarted. The page opens the token again and the worker waits briefly for it.
 */
export type Open =
  | { type: 'open', token: string, route: 'dl', name: string, size: number | null }
  | { type: 'open', token: string, route: 'media', mime: InlineType, size: number }

export type ToWorker = Open | { type: 'close', token: string } | { type: 'ping' } | { type: 'claim' }

export type FromWorker =
  | { type: 'ready' }
  | { type: 'read', id: number, start: number, end: number | null }
  | { type: 'pull', id: number }
  | { type: 'cancel', id: number }

export type ToPort =
  | { type: 'chunk', id: number, data: Uint8Array }
  | { type: 'end', id: number }
  | { type: 'error', id: number }

export type Lost = { type: 'lost', token: string }
