import type { StagedVideo } from './stage'

import { useEffect, useState } from 'react'

import { useLatest } from '../shared/use-latest'

/** The part of the app that `load` imports, once there is a `video`, which is told when it cannot be fetched. */
export const useImported = <Module>(load: () => Promise<Module>, video: StagedVideo | null | undefined) => {
  const [imported, setImported] = useState<Module | null>(null)
  const latest = useLatest(load)

  useEffect(() => {
    if (!video) return
    let live = true
    latest.current().then(module => live && setImported(module), () => live && video.onFail())
    return () => {
      live = false
    }
  }, [video, latest])

  return imported
}
