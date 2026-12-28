import type { Id } from '../../domain/types'

import { useLayoutEffect, useRef } from 'react'
import { useLocation, useSearch } from 'wouter'

/** Opens the viewer with a history entry, steps it in place, and closes it back to where it was opened. */
export const useViewer = () => {
  const [location, navigate] = useLocation()
  const search = useSearch()
  const item = new URLSearchParams(search).get('item') || null
  const pushed = useRef(false)
  const isOpen = item !== null
  useLayoutEffect(() => {
    if (!isOpen) pushed.current = false
  }, [isOpen])

  const href = (item: Id | null) => {
    const params = new URLSearchParams(search)
    if (item === null) params.delete('item')
    else params.set('item', item)
    const query = params.toString()
    return query ? `${location}?${query}` : location
  }
  return {
    item,
    open: (id: Id) => {
      pushed.current = true
      navigate(href(id))
    },
    show: (id: Id) => navigate(href(id), { replace: true }),
    close: () => {
      if (!pushed.current) return navigate(href(null), { replace: true })
      pushed.current = false
      history.back()
    },
  }
}
