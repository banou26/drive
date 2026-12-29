import type { PackSlice } from '../../domain/types'

import { useEffect, useState } from 'react'

import { sniffInline } from '../../domain/sniff'
import { useLatest } from '../shared/use-latest'

/** A video's stored seek previews, frame `i` covering `i * every` to `(i + 1) * every` ms, and how to read one. */
export type SeekFrames = { every: number, frames: readonly PackSlice[], read: (slice: PackSlice, signal: AbortSignal) => Promise<Uint8Array<ArrayBuffer>> }

/** One of them read, with the seconds it covers. */
export type SeekPicture = { blob: Blob, startTime: number, endTime: number }

const keyOf = (slice: PackSlice) => `${slice.pack} ${slice.offset} ${slice.length}`

/**
 * The previews of `seek`, read once while mounted. None until all of them are in, and a player goes without them then:
 * making its own reads the whole file, and here every read is a download.
 */
export const useSeekPictures = (seek: SeekFrames | undefined): SeekPicture[] | undefined => {
  const [pictures, setPictures] = useState<SeekPicture[]>()
  const latest = useLatest(seek)
  const key = seek ? `${seek.every} ${seek.frames.map(keyOf).join()}` : ''

  useEffect(() => {
    const current = latest.current
    if (!current || key === '') return
    const abort = new AbortController()
    const reads = new Map<string, Promise<Blob>>()
    const blobOf = (slice: PackSlice) => {
      const made = reads.get(keyOf(slice)) ?? current.read(slice, abort.signal).then(bytes => new Blob([bytes], { type: sniffInline(bytes) ?? '' }))
      reads.set(keyOf(slice), made)
      return made
    }
    const secondsOf = (index: number) => (index * current.every) / 1000
    Promise.all(current.frames.map(blobOf)).then(blobs => {
      if (!abort.signal.aborted) setPictures(blobs.map((blob, index) => ({ blob, startTime: secondsOf(index), endTime: secondsOf(index + 1) })))
    }, () => {})
    return () => {
      abort.abort()
      setPictures(undefined)
    }
  }, [key, latest])

  return pictures
}
