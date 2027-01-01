import type { ReactNode } from 'react'
import type { Media } from '../../transfer/media'
import type { StagedVideo } from './stage'

import { EmbeddedPlayer } from '@banou/media-player/embed'
import { css } from '@emotion/react'
import { useCallback, useContext, useEffect, useState } from 'react'

import { SNIFF_BYTES, sniffVideoMime } from '../../domain/sniff'
import { openMedia } from '../../transfer/media'
import { MountContext } from '../context'
import { useLatest } from '../shared/use-latest'
import { getAmbientMode } from './ambient-mode'
import Fallback from './fallback'
import { useSeekPictures } from './seek-frames'

const nativeVideoStyle = css`
  display: block;
  width: 100%;
  height: 100%;
  background: #000;
`

// Short pause after FKN does not open the person's player, cleared right away when the browser comes back online.
const REST_MS = 30_000
let refusedAt = -Infinity
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    refusedAt = -Infinity
  })
}

/** Around what plays in the place of the person's player once that has not opened. */
const InItsPlace = ({ children }: { children: ReactNode }) => {
  useEffect(() => {
    refusedAt = Date.now()
  }, [])

  return children
}

/** Small native `<video>` fallback streamed over `/__media/` for cold browsers where the hosted player cannot open. */
const NativeVideo = ({ video }: { video: StagedVideo }) => {
  const [url, setUrl] = useState<string | null>(null)
  const [muted] = useState(() => typeof navigator !== 'undefined' && !navigator.userActivation?.hasBeenActive)
  const fail = useLatest(video.onFail)
  const source = video.source

  useEffect(() => {
    let live = true
    let media: Media | null = null
    const abort = new AbortController()
    void (async () => {
      try {
        const head = new Uint8Array(await new Response(source.read(0, Math.min(SNIFF_BYTES, source.size), abort.signal)).arrayBuffer())
        const mime = sniffVideoMime(head)
        if (!mime) {
          if (live) fail.current()
          return
        }
        media = await openMedia(source, mime)
        if (!live) return media.close()
        setUrl(media.url)
      } catch {
        if (live) fail.current()
      }
    })()
    return () => {
      live = false
      abort.abort()
      media?.close()
    }
  }, [source, fail])

  if (!url) return <Fallback line="Loading" delayed />

  return (
    <video
      ref={element => {
        if (element && muted) element.muted = true
      }}
      css={nativeVideoStyle}
      src={url}
      controls
      autoPlay
      playsInline
      muted={muted}
      onError={() => fail.current()}
    />
  )
}

/** The person's own player, with the settings from their FKN account, which FKN runs in a frame. It stays for the next `video`. */
const OwnPlayer = ({ video }: { video: StagedVideo | null }) => {
  const mount = useContext(MountContext)
  const [isResting, setIsResting] = useState(() => Date.now() - refusedAt < REST_MS)
  useEffect(() => {
    const onOnline = () => {
      refusedAt = -Infinity
      setIsResting(false)
    }
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [])
  const pictures = useSeekPictures(video?.seek)
  const source = video?.source
  const read = useCallback(
    (offset: number, size: number) => new Response(source?.read(offset, Math.min(source.size, offset + size))).arrayBuffer(),
    [source],
  )
  const inPage = video ? <NativeVideo key={video.number} video={video} /> : null
  if (isResting) return inPage

  return (
    <EmbeddedPlayer
      mount={mount}
      video={video?.number ?? 0}
      {...(source ? { read, size: source.size } : {})}
      readsDownload
      autoplay
      ambientMode={getAmbientMode()}
      {...(pictures ? { thumbnails: pictures } : { thumbnailsEnabled: false })}
      onPlaybackError={video?.onFail}
      fallback={<InItsPlace>{inPage}</InItsPlace>}
    />
  )
}

export default OwnPlayer
