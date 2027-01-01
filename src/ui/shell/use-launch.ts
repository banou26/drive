import { useCallback, useEffect } from 'react'
import { useLocation, useSearch } from 'wouter'

import { site } from '../../site'
import { needsServicePage } from '../../transfer/policy'
import { useLibrary, useSession } from '../context'
import { useOpenFolder } from '../files/use-open-folder'
import { useFeedback } from '../shared/feedback'
import { messageOf } from '../shared/message'
import { useLatest } from '../shared/use-latest'
import { backgroundRunLabel } from '../storage/background-label'
import { askBackgroundForLaunch, attachLaunchQueue, receiveLaunchedFiles } from './launch'

/** Consumes files handed to the installed app through `window.launchQueue` once the library is ready. */
export const LaunchConsumer = () => {
  const { uploads, background } = useSession()
  const { status, view } = useLibrary()
  const [location, navigate] = useLocation()
  const search = useSearch()
  const folderId = useOpenFolder()
  const notify = useFeedback()
  const latest = useLatest({ uploads, background, view, location, search, folderId, navigate, notify })
  const ready = status === 'ready'

  const receive = useCallback((files: readonly FileSystemHandle[]) => {
    const {
      uploads: currentUploads,
      background: currentBackground,
      view: currentView,
      location: currentLocation,
      search: currentSearch,
      folderId: currentFolderId,
      navigate: go,
      notify: show,
    } = latest.current
    void receiveLaunchedFiles(files, {
      site,
      location: currentLocation,
      search: currentSearch,
      folderId: currentFolderId,
      navigate: go,
      add: currentUploads.add,
    }).then(({ added, failed }) => {
      if (failed > 0) {
        show({ text: failed === 1 ? '1 shared file could not be read.' : `${failed} shared files could not be read.`, error: true })
      }
      if (added > 0) {
        const needsTab = needsServicePage(currentView)
        void askBackgroundForLaunch(currentBackground, needsTab, backgroundRunLabel(needsTab))
      }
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
