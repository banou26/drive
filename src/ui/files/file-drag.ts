import type { DragEvent } from 'react'
import type { Id } from '../../domain/types'
import type { Row } from './listing'

import { useRef, useState } from 'react'

import { parentOf, subtreeOf } from '../../domain/tree'
import { useSession } from '../context'
import { carriesFiles } from './pick'

const LOCAL = 'application/x-drive-move'

type Drag = { ids: Id[], excluded: Set<Id> }

/** Only this tab knows the dragged IDs. The browser carries an inert marker, never file names or links. */
export const useFileDrag = (
  chosen: readonly Row[],
  upload: (parent: Id | null, transfer: DataTransfer) => void,
  move: (ids: Id[], parent: Id | null) => void,
) => {
  const { library } = useSession()
  const drag = useRef<Drag | null>(null)
  const source = (row: Row) => {
    if (row.crawled) return {}
    return {
      draggable: true,
      onDragStart: (event: DragEvent) => {
        const picked = chosen.includes(row) ? chosen : [row]
        if (picked.some(item => item.crawled)) {
          event.preventDefault()
          return
        }
        const ids = picked.map(item => item.node.id)
        drag.current = { ids, excluded: new Set(subtreeOf(library.view(), ids)) }
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData(LOCAL, '1')
      },
      onDragEnd: () => {
        drag.current = null
      },
    }
  }
  const accepts = (target: Id | null, transfer: DataTransfer) => {
    if (carriesFiles(transfer)) return true
    const current = drag.current
    if (!current || !transfer.types.includes(LOCAL) || (target !== null && current.excluded.has(target))) return false
    return current.ids.some(id => parentOf(library.view(), id) !== target)
  }
  const drop = (target: Id | null, transfer: DataTransfer) => {
    if (!accepts(target, transfer)) return
    if (carriesFiles(transfer)) upload(target, transfer)
    else if (drag.current) move(drag.current.ids, target)
    drag.current = null
  }
  return { source, accepts, drop }
}

export type FileDrag = ReturnType<typeof useFileDrag>

/** External files may also land on the background. A move always needs an explicit destination. */
export const useDropTarget = (drag?: FileDrag, parent: Id | null = null) => {
  const [target, setTarget] = useState<Id | null | undefined>()
  const handle = (event: DragEvent<HTMLDivElement>, dropping: boolean) => {
    if (!drag) return
    const folder = (event.target as Element).closest<HTMLElement>('[data-folder]')?.dataset.folder
    if (folder === undefined && !carriesFiles(event.dataTransfer)) {
      setTarget(undefined)
      return
    }
    const id = folder ?? parent
    if (!drag.accepts(id, event.dataTransfer)) {
      setTarget(undefined)
      return
    }
    event.preventDefault()
    setTarget(dropping ? undefined : folder ?? null)
    if (dropping) drag.drop(id, event.dataTransfer)
  }
  return {
    target,
    handlers: {
      onDragOver: (event: DragEvent<HTMLDivElement>) => handle(event, false),
      onDragLeave: (event: DragEvent<HTMLDivElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setTarget(undefined)
      },
      onDrop: (event: DragEvent<HTMLDivElement>) => handle(event, true),
    },
  }
}
