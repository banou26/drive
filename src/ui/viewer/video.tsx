import type { ExternalThumbnails } from '@banou/media-player'
import type { ByteSource } from '../../backends/port'
import type { PackSlice } from '../../domain/types'

import MediaPlayer, { usePlayer } from '@banou/media-player'
import { css } from '@emotion/react'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { sniffInline } from '../../domain/sniff'
import { useLatest } from '../shared/use-latest'
import { getAmbientMode, setAmbientMode } from './ambient-mode'
import { playerAssets } from './player-assets'

const style = css`
  width: 100%;
  height: 100%;
`

const ASSETS = playerAssets()

/** Mutes a video opened with no gesture on this page, so a direct link still autoplays. */
const StartMuted = () => {
  const player = usePlayer()
  const attached = usePlayer(state => state.hasMedia)

  useEffect(() => {
    if (attached && !navigator.userActivation?.hasBeenActive && !player.muted) player.toggleMuted()
  }, [attached, player])

  return null
}

/** A video's stored seek previews, frame `i` covering `i * every` to `(i + 1) * every` ms, and how to read one. */
export type SeekFrames = { every: number, frames: readonly PackSlice[], read: (slice: PackSlice, signal: AbortSignal) => Promise<Uint8Array<ArrayBuffer>> }

const keyOf = (slice: PackSlice) => `${slice.pack} ${slice.offset} ${slice.length}`

/** The previews of `seek`, read once while mounted. Nothing answers until all of them are in. */
const useStoredThumbnails = (seek: SeekFrames | undefined): ExternalThumbnails | undefined => {
  const [blobs, setBlobs] = useState<Blob[] | null>(null)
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
    Promise.all(current.frames.map(blobOf)).then(made => !abort.signal.aborted && setBlobs(made), () => {})
    return () => {
      abort.abort()
      setBlobs(null)
    }
  }, [key, latest])

  const every = seek?.every
  return useMemo(() => (every === undefined ? undefined : {
    at: (time: number) => {
      const index = Math.floor((time * 1000) / every)
      const blob = index >= 0 ? blobs?.[index] : undefined
      return blob && { blob, startTime: (index * every) / 1000, endTime: ((index + 1) * every) / 1000 }
    },
  }), [every, blobs])
}

type Props = { source: ByteSource, seek?: SeekFrames, onFail: () => void }

const Video = ({ source, seek, onFail }: Props) => {
  const thumbnails = useStoredThumbnails(seek)
  const [ambient, setAmbient] = useState(getAmbientMode)
  const onAmbientChange = useCallback((enabled: boolean) => {
    setAmbient(enabled)
    setAmbientMode(enabled)
  }, [])
  const read = useCallback(
    (offset: number, size: number) => new Response(source.read(offset, Math.min(source.size, offset + size))).arrayBuffer(),
    [source],
  )

  return (
    <div css={style} data-player>
      {/* Without stored previews they are off: making them reads the whole file, and here every read is a download. */}
      <MediaPlayer
        {...ASSETS}
        read={read}
        size={source.size}
        autoplay
        shortcuts="player"
        ambientMode={ambient}
        onAmbientModeChange={onAmbientChange}
        {...(thumbnails ? { thumbnails } : { thumbnailsEnabled: false })}
        onPlaybackError={onFail}
      >
        <StartMuted />
      </MediaPlayer>
    </div>
  )
}

export default Video
