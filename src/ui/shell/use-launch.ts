import { useCallback, useEffect } from 'react'
import { useLocation } from 'wouter'

import { site } from '../../site'
import { useLibrary, useSession } from '../context'
import { useOpenFolder } from '../files/use-open-folder'
import { useFeedback } from '../shared/feedback'
import { messageOf } from '../shared/message'
import { useLatest } from '../shared/use-latest'
import { attachLaunchQueue, receiveLaunchedFiles } from './launch'

/** Consumes files handed to the installed app through `window.launchQueue` once the library is ready. */
export const LaunchConsumer = () => {
  const { uploads } = useSession()
  const { status } = useLibrary()
  const [location] = useLocation()
  const folderId = useOpenFolder()
  const notify = useFeedback()
  const latest = useLatest({ uploads, location, folderId, notify })
  const ready = status === 'ready'

  const receive = useCallback((files: readonly FileSystemHandle[]) => {
    const { uploads: currentUploads, location: currentLocation, folderId: currentFolderId, notify: show } = latest.current
    void receiveLaunchedFiles(files, {
      site,
      location: currentLocation,
      folderId: currentFolderId,
      add: currentUploads.add,
    }).catch((failure: unknown) => show({ text: messageOf(failure), error: true }))
  }, [latest])

  useEffect(() => {
    if (!ready) return
    const queue = window.launchQueue
    if (!queue) return
    return attachLaunchQueue(queue, receive)
  }, [ready, receive])

  return null
}
