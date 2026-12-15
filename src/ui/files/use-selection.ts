import { useEffect, useReducer } from 'react'

import { emptySelection, select } from './selection'

/** The list's selection, emptied whenever `place` changes. */
export const useSelection = (place: string, reveal?: string) => {
  const [selection, dispatch] = useReducer(select, emptySelection)
  useEffect(() => dispatch(reveal ? { type: 'click', id: reveal } : { type: 'reset' }), [place, reveal])
  return [selection, dispatch] as const
}
