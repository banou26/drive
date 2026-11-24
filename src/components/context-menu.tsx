import { css } from '@emotion/react'
import { Download, Eye, FolderInput, Pencil, RotateCcw, Share2, Star, Trash2 } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'

import type { DriveEntry } from '../drive/types'
import { pushLayer } from './layer-stack'

const menuStyle = css`
  position: fixed;
  z-index: 70;
  min-width: 192px;
  padding: 6px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--elevated);
  box-shadow: var(--shadow);
  display: grid;
  gap: 2px;

  button {
    display: flex;
    align-items: center;
    gap: 9px;
    width: 100%;
    padding: 7px 10px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--text);
    font-size: 0.875rem;
    text-align: left;
    cursor: pointer;

    &:hover {
      background: var(--control);
    }

    &.danger {
      color: var(--danger);
    }
  }

  .sep {
    height: 1px;
    margin: 4px 2px;
    background: var(--border);
  }
`

export type ContextMenuProps = {
  x: number
  y: number
  entries: DriveEntry[]
  inTrash: boolean
  onClose: () => void
  onOpen: (entry: DriveEntry) => void
  onDownload: (entries: DriveEntry[]) => void
  onShare: (entry: DriveEntry) => void
  onRename: (entry: DriveEntry) => void
  onMove: (entries: DriveEntry[]) => void
  onToggleStar: (entries: DriveEntry[], starred: boolean) => void
  onTrash: (entries: DriveEntry[]) => void
  onRestore: (entries: DriveEntry[]) => void
  onDeleteForever: (entries: DriveEntry[]) => void
}

export const ContextMenu = ({
  x,
  y,
  entries,
  inTrash,
  onClose,
  onOpen,
  onDownload,
  onShare,
  onRename,
  onMove,
  onToggleStar,
  onTrash,
  onRestore,
  onDeleteForever,
}: ContextMenuProps) => {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })

  const onCloseRef = useRef(onClose)
  useLayoutEffect(() => { onCloseRef.current = onClose }, [onClose])

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const left = Math.min(x, Math.max(8, window.innerWidth - rect.width - 8))
    const top = Math.min(y, Math.max(8, window.innerHeight - rect.height - 8))
    setPos({ left, top })
  }, [x, y])

  useLayoutEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null
    const layer = pushLayer(() => onCloseRef.current())
    const menuEl = ref.current
    const firstItem = menuEl?.querySelector<HTMLButtonElement>('[role="menuitem"]')
    firstItem?.focus({ preventScroll: true })

    const onPointerDown = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onCloseRef.current()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (!layer.isTop() || !ref.current) return
      const items = Array.from(ref.current.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'))
      if (items.length === 0) return
      const activeIdx = items.indexOf(document.activeElement as HTMLButtonElement)
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        items[(activeIdx + 1) % items.length]?.focus()
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        items[(activeIdx - 1 + items.length) % items.length]?.focus()
      } else if (event.key === 'Home') {
        event.preventDefault()
        items[0]?.focus()
      } else if (event.key === 'End') {
        event.preventDefault()
        items[items.length - 1]?.focus()
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
      layer.remove()
      const active = document.activeElement
      if (
        previousFocus
        && previousFocus.isConnected
        && typeof previousFocus.focus === 'function'
        && (!active || active === document.body || menuEl?.contains(active))
      ) {
        previousFocus.focus()
      }
    }
  }, [])

  if (entries.length === 0) return null
  const single = entries.length === 1 ? entries[0] : null
  const allStarred = entries.every((e) => e.starred === true)

  return (
    <div ref={ref} css={menuStyle} style={{ left: `${pos.left}px`, top: `${pos.top}px` }} role="menu">
      {inTrash ? (
        <>
          <button type="button" role="menuitem" onClick={() => { onClose(); onRestore(entries) }}>
            <RotateCcw size={15} />
            Restore
          </button>
          <button type="button" role="menuitem" className="danger" onClick={() => { onClose(); onDeleteForever(entries) }}>
            <Trash2 size={15} />
            Delete forever
          </button>
        </>
      ) : (
        <>
          {single && (
            <button type="button" role="menuitem" onClick={() => { onClose(); onOpen(single) }}>
              <Eye size={15} />
              {single.kind === 'folder' ? 'Open' : 'Preview'}
            </button>
          )}
          <button type="button" role="menuitem" onClick={() => { onClose(); onDownload(entries) }}>
            <Download size={15} />
            {entries.length === 1 && single?.kind === 'file' ? 'Download' : 'Download ZIP'}
          </button>
          {single?.kind === 'file' && (
            <button type="button" role="menuitem" onClick={() => { onClose(); onShare(single) }}>
              <Share2 size={15} />
              Share
            </button>
          )}
          <div className="sep" />
          {single && (
            <button type="button" role="menuitem" onClick={() => { onClose(); onRename(single) }}>
              <Pencil size={15} />
              Rename
            </button>
          )}
          <button type="button" role="menuitem" onClick={() => { onClose(); onMove(entries) }}>
            <FolderInput size={15} />
            Move to
          </button>
          <button type="button" role="menuitem" onClick={() => { onClose(); onToggleStar(entries, !allStarred) }}>
            <Star size={15} />
            {allStarred ? 'Remove star' : 'Add star'}
          </button>
          <div className="sep" />
          <button type="button" role="menuitem" className="danger" onClick={() => { onClose(); onTrash(entries) }}>
            <Trash2 size={15} />
            Move to trash
          </button>
        </>
      )}
    </div>
  )
}
