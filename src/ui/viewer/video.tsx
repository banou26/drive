import type { SeekPicture } from './seek-frames'

import MediaPlayer, { usePlayer } from '@banou/media-player'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { getAmbientMode, setAmbientMode } from './ambient-mode'
import { playerAssets } from './player-assets'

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

type Props = {
  size: number
  read: (offset: number, size: number) => Promise<ArrayBuffer>
  pictures?: SeekPicture[]
  onFail: () => void
}

const Video = ({ size, read, pictures, onFail }: Props) => {
  const thumbnails = useMemo(
    () => pictures && { at: (time: number) => pictures.find(({ startTime, endTime }) => time >= startTime && time < endTime) },
    [pictures],
  )
  const [ambient, setAmbient] = useState(getAmbientMode)
  const onAmbientChange = useCallback((enabled: boolean) => {
    setAmbient(enabled)
    setAmbientMode(enabled)
  }, [])

  return (
    <MediaPlayer
      {...ASSETS}
      read={read}
      size={size}
      readsDownload
      autoplay
      shortcuts="player"
      ambientMode={ambient}
      onAmbientModeChange={onAmbientChange}
      {...(thumbnails ? { thumbnails } : { thumbnailsEnabled: false })}
      onPlaybackError={onFail}
    >
      <StartMuted />
    </MediaPlayer>
  )
}

export default Video
