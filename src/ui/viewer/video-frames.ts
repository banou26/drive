import type { VideoFrame, VideoFrames } from '../../transfer/video-thumbs'

import { convertToBlob } from '@banou/ponyfill/canvas'
import { makeThumbnailer } from 'libav-wasm'

import { frameEvery, MAX_SEEK_FRAMES } from '../../transfer/video-thumbs'
import { playerAssets } from './player-assets'

type Thumbnailer = Awaited<ReturnType<typeof makeThumbnailer>>

const DECODE_MS = 10_000
const BUDGET_MS = 180_000

const settle = <T>(promise: Promise<T>, ms: number, signal: AbortSignal): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let stop = () => {}
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      if (signal.aborted) return reject(signal.reason)
      timer = setTimeout(() => reject(new Error('timed out')), Math.max(0, ms))
      stop = () => reject(signal.reason)
      signal.addEventListener('abort', stop, { once: true })
    }),
  ]).finally(() => {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  })
}

const end = (thumbnailer: Thumbnailer) => {
  void thumbnailer.destroy().catch(() => {})
  thumbnailer.worker.terminate()
}

/** The last keyframe at or before each wanted time up to `spanMs`, each once, in seconds as libav gives them. */
const pick = (keyframes: readonly number[], spanMs: number, every: number): number[] => {
  const picked = new Set<number>()
  for (let index = 0; index < MAX_SEEK_FRAMES && (index === 0 || index * every < spanMs); index++) {
    const at = keyframes.findLast(time => time * 1000 <= index * every) ?? keyframes[0]
    if (at !== undefined) picked.add(at)
  }
  return [...picked]
}

const scaled = async (png: ArrayBuffer, width: number): Promise<Blob> => {
  const bitmap = await createImageBitmap(new Blob([png], { type: 'image/png' }))
  try {
    const scale = Math.min(1, width / bitmap.width)
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)))
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return await convertToBlob(canvas, { type: 'image/webp', quality: 0.8 })
  } finally {
    bitmap.close()
  }
}

/** Decodes keyframes with libav's thumbnailer on a worker of its own, which is ended before this resolves. */
export const videoFrames: VideoFrames = async (file, { durationMs: given, width, signal }) => {
  signal.throwIfAborted()
  const deadline = Date.now() + BUDGET_MS
  const { publicPath, libavWorkerUrl } = playerAssets()
  const making = makeThumbnailer({ publicPath, workerUrl: libavWorkerUrl, workerOptions: { type: 'module' }, length: file.size, read: file.read })
  const thumbnailer = await settle(making, deadline - Date.now(), signal).catch((error: unknown) => {
    void making.then(end, () => {})
    throw error
  })
  const frames: VideoFrame[] = []
  let durationMs = given ?? null
  try {
    const { duration, indexes } = await settle(thumbnailer.init(), deadline - Date.now(), signal)
    durationMs = given ?? (Number.isFinite(duration) && duration > 0 ? Math.round(duration * 1000) : null)
    // Reading the file's last keyframe runs libav's demuxer into the end of the file, which crashes it.
    const keyframes = (indexes.length > 1 ? indexes.slice(0, -1) : indexes).map(index => index.timestamp)
    const span = durationMs ?? (indexes.at(-1)?.timestamp ?? 0) * 1000
    for (const time of pick(keyframes, span, frameEvery(durationMs))) {
      if (Date.now() >= deadline) break
      try {
        const png = await settle(thumbnailer.readKeyframe(time), Math.min(DECODE_MS, deadline - Date.now()), signal)
        frames.push({ at: Math.round(time * 1000), blob: await scaled(png, width) })
      } catch {
        signal.throwIfAborted()
      }
    }
  } finally {
    end(thumbnailer)
  }
  signal.throwIfAborted()
  return { durationMs, every: frameEvery(durationMs), frames }
}
