import type { ReactNode } from 'react'
import type { ByteSource } from '../../backends/port'
import type { SeekFrames } from './seek-frames'

import { css } from '@emotion/react'
import { createContext, useContext, useLayoutEffect, useState } from 'react'

import { useLatest } from '../shared/use-latest'
import Fallback from './fallback'
import { useImported } from './use-imported'

const style = css`
  position: relative;
  width: 100%;
  height: 100%;
`

const playerStyle = css`
  position: absolute;
  inset: 0;
`

const awayStyle = css`
  visibility: hidden;
`

/** A video that a file of the page shows. `number` tells it from the ones before it. */
export type StagedVideo = { number: number, source: ByteSource, seek?: SeekFrames, onFail: () => void }

const StageContext = createContext<(video: StagedVideo | null) => void>(() => {})

let videos = 0

/** Plays `source` on the stage around it for as long as it is mounted. */
export const OnStage = ({ source, seek, onFail }: Omit<StagedVideo, 'number'>) => {
  const show = useContext(StageContext)
  const failed = useLatest(onFail)
  const [number] = useState(() => ++videos)

  useLayoutEffect(() => {
    show({ number, source, seek, onFail: () => failed.current() })
    return () => show(null)
  }, [show, number, source, seek, failed])

  return null
}

/** Where the videos of `children` play: over them, all in one player, which takes a moment to open and stays until this goes. */
const Stage = ({ children }: { children: ReactNode }) => {
  // `undefined` until the first video, so files without one load no player.
  const [video, setVideo] = useState<StagedVideo | null>()
  const player = useImported(() => import('./own-player'), video)

  return (
    <StageContext.Provider value={setVideo}>
      <div css={style}>
        {children}
        {video === undefined ? null : (
          <div css={[playerStyle, !video && awayStyle]} data-player>
            {player ? <player.default video={video} /> : <Fallback line="Loading" delayed />}
          </div>
        )}
      </div>
    </StageContext.Provider>
  )
}

export default Stage
