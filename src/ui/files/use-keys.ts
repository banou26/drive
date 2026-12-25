import type { KeyboardEvent, RefObject } from 'react'
import type { Id } from '../../domain/types'
import type { Anchor } from '../shared/menu'
import type { PickMode } from './item-controls'
import type { Row } from './listing'
import type { Selection, SelectionAction } from './selection'

import { isFile } from '../../domain/types'

type Options = {
  container: RefObject<HTMLDivElement | null>
  ids: readonly Id[]
  activeRow: Row | undefined
  selection: Selection
  dispatch: (action: SelectionAction) => void
  /** How many items each key goes on by, beside Home and End. */
  steps: Record<string, number>
  /** The element of the row, which its menu opens at. */
  elementId: (id: Id) => string
  onOpen?: (row: Row) => void
  onMenu?: (row: Row, anchor: Anchor) => void
  onDelete?: () => void
  onRename?: (row: Row) => void
}

/** What the keys and a click do in the list and in the grid of files. The focus stays on the container, and one row is active. */
export const useKeys = ({ container, ids, activeRow, selection, dispatch, steps, elementId, onOpen, onMenu, onDelete, onRename }: Options) => {
  const pick = ({ node: { id } }: Row, how: PickMode) => {
    container.current?.focus({ preventScroll: true })
    dispatch(how === 'range' ? { type: 'range', id, ids } : how === 'toggle' ? { type: 'toggle', id } : { type: 'click', id })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return
    const { key } = event
    const command = event.ctrlKey || event.metaKey
    const by = { Home: -Infinity, End: Infinity, ...steps }[key]
    if (by !== undefined) dispatch({ type: 'move', by, extend: event.shiftKey, ids })
    else if (command && key.toLowerCase() === 'a') dispatch({ type: 'all', ids })
    else if (key === ' ' && activeRow && (command || !onOpen || !isFile(activeRow.node))) pick(activeRow, 'toggle')
    else if ((key === 'Enter' || key === ' ') && activeRow && onOpen) onOpen(activeRow)
    else if (key === 'Delete' && onDelete && selection.selected.size > 0) onDelete()
    else if (key === 'F2' && activeRow && onRename) onRename(activeRow)
    else if (key === 'Escape' && selection.selected.size > 0) dispatch({ type: 'clear' })
    else if ((key === 'ContextMenu' || (key === 'F10' && event.shiftKey)) && activeRow && onMenu) {
      const element = document.getElementById(elementId(activeRow.node.id))
      if (element) onMenu(activeRow, element)
    } else return
    event.preventDefault()
  }

  return { pick, onKeyDown }
}
