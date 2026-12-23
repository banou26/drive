import type { DragEvent } from 'react'
import type { Id } from '../../domain/types'
import type { Row } from './listing'

import { useRef, useState } from 'react'

import { parseCrawledFolderId } from '../../domain/crawl'
import { subtreeOf } from '../../domain/tree'
import { useSession } from '../context'
import { canMove, ownIds } from './listed'
import { carriesFiles } from './pick'

const LOCAL = 'application/x-drive-move'

/** Only this tab knows the dragged rows. The browser carries an inert marker, never file names or links. */
export const useFileDrag = (
  chosen: readonly Row[],
  upload: (parent: Id | null, transfer: DataTransfer) => void,
  move: (rows: readonly Row[], parent: Id | null) => void,
) => {
  const { library, crawl } = useSession()
  const drag = useRef<{ rows: readonly Row[], excluded: ReadonlySet<Id> } | null>(null)
  const source = (row: Row) => ({
    draggable: true,
    onDragStart: (event: DragEvent) => {
      const rows = chosen.includes(row) ? chosen : [row]
      drag.current = { rows, excluded: new Set(subtreeOf(library.view(), ownIds(rows))) }
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData(LOCAL, '1')
    },
    onDragEnd: () => {
      drag.current = null
    },
  })
  const accepts = (target: Id | null, transfer: DataTransfer) => {
    // Drive keeps what it uploads in folders of its own.
    if (carriesFiles(transfer)) return target === null || parseCrawledFolderId(target) === null
    const current = drag.current
    if (!current || !transfer.types.includes(LOCAL) || (target !== null && current.excluded.has(target))) return false
    return canMove(library.view(), crawl.view(), current.rows, target)
  }
  const drop = (target: Id | null, transfer: DataTransfer) => {
    if (!accepts(target, transfer)) return
    if (carriesFiles(transfer)) upload(target, transfer)
    else if (drag.current) move(drag.current.rows, target)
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
