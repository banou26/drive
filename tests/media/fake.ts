import type { Decode } from '../../src/media/describe'
import type { MediaTools } from '../../src/media/tools'

import { describe } from '../../src/media/describe'
import { hashFile } from '../../src/crypto/sha256'

/** The size a PNG's IHDR names, as the worker's decoder would answer it. */
export const pngSize: Decode = async file => {
  const head = new Uint8Array(await file.slice(0, 24).arrayBuffer())
  if (head[0] !== 0x89 || head[1] !== 0x50) return null
  const view = new DataView(head.buffer)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

export const PICTURE = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 9, 8, 7, 6, 0x57, 0x45, 0x42, 0x50])

/** The media tools over the pure code, with a thumb that answers a small fixed picture and a shrink that keeps the bytes, counting every call. */
export const fakeMedia = (overrides: Partial<MediaTools> = {}) => {
  const calls = { hash: 0, describe: 0, thumb: 0, shrink: 0, picture: 0, close: 0 }
  const tools: MediaTools = {
    hash: (file, signal) => {
      calls.hash++
      return hashFile(file, signal)
    },
    describe: (file, modifiedAt, deviceZone) => {
      calls.describe++
      return describe(file, modifiedAt, deviceZone, pngSize)
    },
    thumb: async () => {
      calls.thumb++
      return { bytes: PICTURE.slice(), width: 4, height: 3, tint: '#102030' }
    },
    shrink: async file => {
      calls.shrink++
      return new Uint8Array(await file.arrayBuffer())
    },
    picture: async () => {
      calls.picture++
      return null
    },
    close: () => {
      calls.close++
    },
    ...overrides,
  }
  return Object.assign(tools, { calls })
}
