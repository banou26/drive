import type { ByteSource } from '../../backends/port'

import MediaPlayer, { usePlayer } from '@banou/media-player'
import { css } from '@emotion/react'
import { useCallback, useEffect } from 'react'

import { playerAssets } from './player-assets'

const style = css`
  width: 100%;
  height: 100%;
  background: #000;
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

type Props = { source: ByteSource, onFail: () => void }

const Video = ({ source, onFail }: Props) => {
  const read = useCallback(
    (offset: number, size: number) => new Response(source.read(offset, Math.min(source.size, offset + size))).arrayBuffer(),
    [source],
  )

  return (
    <div css={style} data-player>
      {/* Seek previews are off: making them reads the whole file, and here every read is a download. */}
      <MediaPlayer
        {...ASSETS}
        read={read}
        size={source.size}
        autoplay
        shortcuts="player"
        thumbnailsEnabled={false}
        onPlaybackError={onFail}
      >
        <StartMuted />
      </MediaPlayer>
    </div>
  )
}

export default Video
