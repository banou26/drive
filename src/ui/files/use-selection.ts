import { useEffect, useReducer } from 'react'

import { emptySelection, select } from './selection'

/** The list's selection, emptied whenever `place` changes. */
export const useSelection = (place: string) => {
  const [selection, dispatch] = useReducer(select, emptySelection)
  useEffect(() => dispatch({ type: 'reset' }), [place])
  return [selection, dispatch] as const
}
