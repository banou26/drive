import type { Decode } from './describe'
import type { Reply, Request } from './tools'

import { describe } from './describe'
import { hashFile } from '../crypto/sha256'
import { makePicture, makeThumb, shrink } from './thumb'

const running = new Map<number, AbortController>()

const decode: Decode = async file => {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const size = { width: bitmap.width, height: bitmap.height }
  bitmap.close()
  return size
}

const work = (request: Exclude<Request, { op: 'cancel' }>, signal: AbortSignal): Promise<unknown> => {
  if (request.op === 'hash') return hashFile(request.file, signal)
  if (request.op === 'describe') return describe(request.file, request.modifiedAt, request.deviceZone, decode)
  if (request.op === 'picture') return makePicture(request.file)
  if (request.op === 'shrink') return shrink(request.file, request.edge, request.quality)
  return makeThumb(request.file)
}

const reply = (message: Reply, transfer: Transferable[] = []) => postMessage(message, { transfer })

addEventListener('message', (event: MessageEvent<Request>) => {
  const request = event.data
  if (request.op === 'cancel') {
    running.get(request.id)?.abort()
    return
  }
  const abort = new AbortController()
  running.set(request.id, abort)
  work(request, abort.signal).then(
    value => {
      const bytes = value instanceof Uint8Array ? value : (value as { bytes?: unknown } | null)?.bytes
      reply({ id: request.id, value }, bytes instanceof Uint8Array ? [bytes.buffer] : [])
    },
    (error: unknown) => reply({ id: request.id, error: String(error) }),
  ).finally(() => running.delete(request.id))
})
