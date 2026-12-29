import type { ReactNode } from 'react'
import type { SeekPicture } from './seek-frames'
import type { StagedVideo } from './stage'

import { EmbeddedPlayer } from '@banou/media-player/embed'
import { useCallback, useContext, useEffect, useState } from 'react'

import { MountContext } from '../context'
import { getAmbientMode } from './ambient-mode'
import Fallback from './fallback'
import { useSeekPictures } from './seek-frames'
import { useImported } from './use-imported'

// FKN can take twelve seconds to not open the person's player, so the viewers of the next ten minutes do not wait for it.
const REST_MS = 600_000
let refusedAt = -Infinity

/** Around what plays in the place of the person's player once that has not opened. */
const InItsPlace = ({ children }: { children: ReactNode }) => {
  useEffect(() => {
    refusedAt = Date.now()
  }, [])

  return children
}

type PagePlayerProps = { video: StagedVideo, read: (offset: number, size: number) => Promise<ArrayBuffer>, pictures?: SeekPicture[] }

/** The player that Drive has itself, for where FKN does not open the person's own. */
const PagePlayer = ({ video, read, pictures }: PagePlayerProps) => {
  const page = useImported(() => import('./video'), video)

  return page
    ? <page.default size={video.source.size} read={read} pictures={pictures} onFail={video.onFail} />
    : <Fallback line="Loading" delayed />
}

/** The person's own player, with the settings from their FKN account, which FKN runs in a frame. It stays for the next `video`. */
const OwnPlayer = ({ video }: { video: StagedVideo | null }) => {
  const mount = useContext(MountContext)
  const [isResting] = useState(() => Date.now() - refusedAt < REST_MS)
  const pictures = useSeekPictures(video?.seek)
  const source = video?.source
  const read = useCallback(
    (offset: number, size: number) => new Response(source?.read(offset, Math.min(source.size, offset + size))).arrayBuffer(),
    [source],
  )
  const inPage = video ? <PagePlayer key={video.number} video={video} read={read} pictures={pictures} /> : null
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
