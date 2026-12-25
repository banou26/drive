import type { Id } from '../../domain/types'

import { useLocation, useSearch } from 'wouter'

import { rememberSequence } from './sequence'

const VIEWER_PATH = /^\/(files(\/[^/]+)?|shared|photos|albums\/[^/]+)$/

let pushed = false

/** For a viewer that went away by itself, as with the Back button: the next one may be opened by its address. */
export const forgetOpening = () => {
  pushed = false
}

/** The file `?item=` names, on the lists that open the viewer. */
export const useViewerItem = (): Id | null => {
  const [location] = useLocation()
  const item = new URLSearchParams(useSearch()).get('item')
  return item && VIEWER_PATH.test(location) ? item : null
}

/** Opens the viewer with a history entry, steps it in place, and closes it back to where it was opened. */
export const useViewer = () => {
  const [location, navigate] = useLocation()
  const search = useSearch()
  const href = (item: Id | null) => {
    const params = new URLSearchParams(search)
    if (item === null) params.delete('item')
    else params.set('item', item)
    const query = params.toString()
    return query ? `${location}?${query}` : location
  }
  return {
    open: (id: Id, ids: readonly Id[]) => {
      rememberSequence(ids)
      pushed = true
      navigate(href(id))
    },
    show: (id: Id) => navigate(href(id), { replace: true }),
    close: () => {
      if (!pushed) return navigate(href(null), { replace: true })
      pushed = false
      history.back()
    },
  }
}
