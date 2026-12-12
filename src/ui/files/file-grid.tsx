import type { DragEvent, KeyboardEvent, ReactNode, RefObject } from 'react'
import type { Id, LibraryView } from '../../domain/types'
import type { ThumbSource } from '../photos/use-thumb'
import type { Anchor } from '../shared/menu'
import type { Row as RowData } from './listing'
import type { PickMode } from './row'
import type { Selection, SelectionAction } from './selection'
import type { UpdatingFile } from './updating'

import { css } from '@emotion/react'
import { Ellipsis, File, FileImage, FileText, FileVideo, Film, Folder, Images, Star } from 'lucide-react'
import { memo, useEffect, useRef, useState } from 'react'

import { kindOf } from '../../domain/sniff'
import { isFile } from '../../domain/types'
import { sliceKey, useLibraryThumbs, useThumb } from '../photos/use-thumb'
import { formatDate, formatSize } from '../shared/format'
import IconButton from '../shared/icon-button'
import { draggingStyle, dropStyle } from './list-style'
import { intersects } from './marquee'
import MarqueeBox from './marquee-box'
import { carriesFiles } from './pick'
import ProviderBadges from './provider-badges'
import UpdatingBadge from './updating-badge'
import { useMarquee } from './use-marquee'

const wrapStyle = css`
  position: relative;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  outline: none;
`

const gridStyle = css`
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(156px, 1fr));
  align-content: start;
  gap: 12px;
  padding: 16px;
`

const cardStyle = css`
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  cursor: default;
  user-select: none;
  transition: background 120ms, border-color 120ms;

  &:hover {
    border-color: var(--border-strong);
    background: var(--hover-wash);
  }

  &[aria-selected='true'] {
    border-color: var(--accent);
    background: var(--accent-wash);
  }

  &[data-active] {
    box-shadow: 0 0 0 2px var(--focus);
  }

  .reveal {
    opacity: 0;
  }

  &:hover .reveal, &[data-active] .reveal, .reveal:focus-visible, .reveal[data-on] {
    opacity: 1;
  }
`

const iconBoxStyle = css`
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 84px;
  border-radius: 6px;
  background: var(--sunken);
  color: var(--muted);

  /* Over a picture the card's buttons sit on a dark wash, so they read on any picture. */
  &:has(img) .reveal button, &:has(img) .reveal button:hover:not(:disabled) {
    background: rgba(0, 0, 0, 0.45);
    color: var(--on-photo);
  }

  &:has(img) .reveal button:hover:not(:disabled) {
    background: rgba(0, 0, 0, 0.6);
  }
`

const pictureStyle = css`
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: inherit;

  img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    -webkit-touch-callout: none;
    pointer-events: none;
  }
`

const videoMarkStyle = css`
  position: absolute;
  bottom: 6px;
  left: 6px;
  display: flex;
  color: var(--on-photo);
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.6));
`

const topLeftStyle = css`
  position: absolute;
  top: 4px;
  left: 4px;
`

const topRightStyle = css`
  position: absolute;
  top: 4px;
  right: 4px;
`

const starredStyle = css`
  color: var(--accent);
`

const nameStyle = css`
  overflow: hidden;
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
`

const metaStyle = css`
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
`

const metaRowStyle = css`
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
`

const emptyStyle = css`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 64px 16px;
  color: var(--muted);
  font-size: 14px;
`

const iconFor = (row: RowData) => {
  if (row.link?.kind === 'album') return Images
  if (!isFile(row.node)) return Folder
  const kind = kindOf(row.node.name, row.size ?? 0, new Uint8Array())
  if (kind.kind === 'image' || kind.kind === 'heif') return FileImage
  if (kind.kind === 'video') return FileVideo
  if (kind.kind === 'text') return FileText
  return File
}

/** The picture a file's card shows in place of its icon once loaded: `key` names it for `useThumb`. */
export type CardThumb = { key: string, video: boolean }

/** The card picture of a library file whose content has one; folders, links and files from a crawl have none. */
export const cardThumb = (view: LibraryView, row: RowData): CardThumb | undefined => {
  if (!isFile(row.node)) return undefined
  const content = view.contents.get(row.node.contentId)
  if (!content?.thumbs) return undefined
  return { key: sliceKey(content.thumbs.grid), video: content.media?.kind === 'video' }
}

/** Tells `change` true once `element` comes near the grid's view, and false once it is far from it again. */
type Watch = (element: Element, change: (near: boolean) => void) => () => void

// A card loads within NEAR of the view and lets go beyond FAR, so a long scroll keeps only a few screens of pictures.
const NEAR = '400px 0px'
const FAR = '300% 0px'

/** One pair of observers for a grid, rooted at its scroller: an observer rooted elsewhere ignores the scroller's margin. */
const createWatch = (root: Element): Watch => {
  const listeners = new Map<Element, (near: boolean) => void>()
  let observers: [IntersectionObserver, IntersectionObserver] | null = null
  const tell = (near: boolean) => (entries: IntersectionObserverEntry[]) => {
    for (const entry of entries) if (entry.isIntersecting === near) listeners.get(entry.target)?.(near)
  }
  return (element, change) => {
    observers ??= [
      new IntersectionObserver(tell(true), { root, rootMargin: NEAR }),
      new IntersectionObserver(tell(false), { root, rootMargin: FAR }),
    ]
    listeners.set(element, change)
    for (const observer of observers) observer.observe(element)
    return () => {
      listeners.delete(element)
      for (const observer of observers ?? []) observer.unobserve(element)
    }
  }
}

const watches = new WeakMap<Element, Watch>()

/** Whether the card `ref` holds is near its grid's view (`NEAR`), until it is far from it (`FAR`). */
const useNear = (ref: RefObject<Element | null>): boolean => {
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    const element = ref.current
    const root = element?.closest('[role="grid"]')
    if (!element || !root || typeof IntersectionObserver === 'undefined') return
    let watch = watches.get(root)
    if (!watch) watches.set(root, watch = createWatch(root))
    return watch(element, setNear)
  }, [ref])
  return near
}

// An image's or a video's icon, as only those have pictures, stays until the picture has loaded, and when it cannot.
const CardPicture = memo(({ thumb, source }: { thumb: CardThumb, source: ThumbSource }) => {
  const ref = useRef<HTMLSpanElement>(null)
  const url = useThumb(useNear(ref) ? thumb.key : undefined, source)
  const Icon = thumb.video ? FileVideo : FileImage
  return (
    <span ref={ref} css={pictureStyle}>
      {url ? <img src={url} alt="" draggable={false} /> : <Icon size={34} aria-hidden />}
      {url && thumb.video ? <span css={videoMarkStyle}><Film size={16} aria-hidden /></span> : null}
    </span>
  )
})

type Target = Id | null | undefined

type Props = {
  label: string
  rows: readonly RowData[]
  location?: (row: RowData) => string
  updatingFor?: (row: RowData) => UpdatingFile | undefined
  /** The picture a file's card shows in place of its icon (`cardThumb`). */
  thumbOf?: (row: RowData) => CardThumb | undefined
  selection: Selection
  dispatch: (action: SelectionAction) => void
  onOpen?: (row: RowData) => void
  onMenu?: (row: RowData, anchor: Anchor) => void
  onStar?: (row: RowData) => void
  onDelete?: () => void
  onRename?: (row: RowData) => void
  onDrop?: (target: Id | null, transfer: DataTransfer) => void
  empty: ReactNode
}

/** Responsive grid layout for unified Files view, showing provider tags over each item icon. */
const FileGrid = (props: Props) => {
  const { label, rows, location, updatingFor, thumbOf, selection, dispatch, onOpen, onMenu, onStar, onDrop, empty } = props
  const thumbs = useLibraryThumbs()
  const ref = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const wasDraggingRef = useRef(false)
  const [target, setTarget] = useState<Target>(undefined)
  const [now] = useState(Date.now)
  const ids = rows.map(row => row.node.id)
  const activeIndex = selection.active === null ? -1 : ids.indexOf(selection.active)
  const activeRow = rows[activeIndex]
  const marquee = useMarquee({
    containerRef: ref,
    ids,
    selection,
    dispatch,
    hitTest: rect => {
      const container = ref.current
      const gridEl = gridRef.current
      if (!container || !gridEl) return []
      const box = container.getBoundingClientRect()
      const hitSet = new Set<Id>()
      for (const el of gridEl.querySelectorAll<HTMLElement>('[data-item-id]')) {
        const id = el.dataset.itemId
        if (!id) continue
        const b = el.getBoundingClientRect()
        const itemRect = {
          left: b.left - box.left + container.scrollLeft,
          top: b.top - box.top + container.scrollTop,
          right: b.right - box.left + container.scrollLeft,
          bottom: b.bottom - box.top + container.scrollTop,
        }
        if (intersects(rect, itemRect)) hitSet.add(id)
      }
      return ids.filter(id => hitSet.has(id))
    },
  })

  useEffect(() => {
    const justEnded = wasDraggingRef.current && !marquee.dragging
    wasDraggingRef.current = marquee.dragging
    if (!activeRow || marquee.dragging || justEnded) return
    document.getElementById(`card-${activeRow.node.id}`)?.scrollIntoView({ block: 'nearest' })
  }, [activeRow, marquee.dragging])

  const columnsCount = () => {
    const first = gridRef.current?.firstElementChild as HTMLElement | null
    if (!gridRef.current || !first || first.offsetWidth === 0) return 1
    return Math.max(1, Math.floor((gridRef.current.clientWidth - 32 + 12) / (first.offsetWidth + 12)))
  }

  const pick = (row: RowData, how: PickMode) => {
    ref.current?.focus({ preventScroll: true })
    const id = row.node.id
    dispatch(how === 'range' ? { type: 'range', id, ids } : how === 'toggle' ? { type: 'toggle', id } : { type: 'click', id })
  }

  const move = (by: number, extend: boolean) => dispatch({ type: 'move', by, extend, ids })

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const command = event.ctrlKey || event.metaKey
    const key = event.key
    if (key === 'ArrowRight') move(1, event.shiftKey)
    else if (key === 'ArrowLeft') move(-1, event.shiftKey)
    else if (key === 'ArrowDown') move(columnsCount(), event.shiftKey)
    else if (key === 'ArrowUp') move(-columnsCount(), event.shiftKey)
    else if (key === 'Home' || key === 'End') move(key === 'End' ? Infinity : -Infinity, event.shiftKey)
    else if (command && key.toLowerCase() === 'a') dispatch({ type: 'all', ids })
    else if (key === 'Enter' && activeRow && onOpen) onOpen(activeRow)
    else if (key === 'Delete' && props.onDelete && selection.selected.size > 0) props.onDelete()
    else if (key === 'F2' && activeRow && props.onRename) props.onRename(activeRow)
    else if (key === 'Escape' && selection.selected.size > 0) dispatch({ type: 'clear' })
    else if ((key === 'ContextMenu' || (key === 'F10' && event.shiftKey)) && activeRow && onMenu) {
      const element = document.getElementById(`card-${activeRow.node.id}`)
      if (element) onMenu(activeRow, element)
    } else return
    event.preventDefault()
  }

  const over = (event: DragEvent<HTMLDivElement>) => {
    if (!onDrop || !carriesFiles(event.dataTransfer)) return
    event.preventDefault()
    const folder = (event.target as HTMLElement).closest<HTMLElement>('[data-folder]')?.dataset.folder
    setTarget(folder ?? null)
  }

  const drop = (event: DragEvent<HTMLDivElement>) => {
    if (!onDrop || !carriesFiles(event.dataTransfer)) return
    event.preventDefault()
    const folder = (event.target as HTMLElement).closest<HTMLElement>('[data-folder]')?.dataset.folder
    setTarget(undefined)
    onDrop(folder ?? null, event.dataTransfer)
  }

  return (
    <div
      ref={ref}
      role="grid"
      aria-label={label}
      aria-multiselectable
      aria-activedescendant={activeRow ? `card-${activeRow.node.id}` : undefined}
      tabIndex={0}
      css={[wrapStyle, target === null && dropStyle, marquee.dragging && draggingStyle]}
      onKeyDown={onKeyDown}
      onPointerDown={marquee.onPointerDown}
      onClickCapture={marquee.onClickCapture}
      onDragOver={over}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setTarget(undefined)
      }}
      onDrop={drop}
      onClick={event => {
        if (event.target === event.currentTarget || event.target === gridRef.current) dispatch({ type: 'clear' })
      }}
    >
      {rows.length === 0 ? (
        <div css={emptyStyle}>{empty}</div>
      ) : (
        <div ref={gridRef} role="row" css={gridStyle}>
          {rows.map(row => {
            const { node, size, date, link } = row
            const folder = !isFile(node)
            const Icon = iconFor(row)
            const selected = selection.selected.has(node.id)
            const active = node.id === selection.active
            const loc = location?.(row)
            const updating = updatingFor?.(row)
            const thumb = thumbOf?.(row)
            const detail = [
              size === null ? 'Folder' : formatSize(size),
              loc || formatDate(date, now),
            ].filter(Boolean).join(' · ')
            return (
              <div
                key={node.id}
                role="gridcell"
                id={`card-${node.id}`}
                data-item-id={node.id}
                aria-label={node.name}
                aria-selected={selected}
                data-active={active || undefined}
                data-folder={folder && !link && !row.crawled ? node.id : undefined}
                css={[cardStyle, target === node.id && dropStyle]}
                onClick={event => pick(row, event.shiftKey ? 'range' : event.ctrlKey || event.metaKey ? 'toggle' : 'one')}
                onDoubleClick={() => onOpen?.(row)}
                onContextMenu={event => {
                  if (!onMenu) return
                  event.preventDefault()
                  if (!selected) pick(row, 'one')
                  onMenu(row, { x: event.clientX, y: event.clientY })
                }}
              >
                <div css={iconBoxStyle}>
                  {thumb ? <CardPicture thumb={thumb} source={thumbs} /> : <Icon size={34} aria-hidden />}
                  {onStar && !row.crawled ? (
                    <span
                      className="reveal"
                      data-on={node.starred || undefined}
                      css={[topLeftStyle, node.starred && starredStyle]}
                    >
                      <IconButton
                        icon={Star}
                        fill={node.starred}
                        label={node.starred ? 'Unstar' : 'Star'}
                        aria-pressed={node.starred}
                        tabIndex={-1}
                        onClick={event => {
                          event.stopPropagation()
                          onStar(row)
                        }}
                      />
                    </span>
                  ) : null}
                  {onMenu ? (
                    <span className="reveal" css={topRightStyle}>
                      <IconButton
                        icon={Ellipsis}
                        label="More"
                        aria-haspopup="menu"
                        tabIndex={-1}
                        onClick={event => {
                          event.stopPropagation()
                          onMenu(row, event.currentTarget)
                        }}
                      />
                    </span>
                  ) : null}
                  <ProviderBadges badges={row.providers} variant="overlay" />
                </div>
                <span css={nameStyle} title={node.name}>{node.name}</span>
                {updating ? (
                  <div css={metaRowStyle}>
                    <span css={metaStyle} title={detail}>{detail}</span>
                    <UpdatingBadge updating={updating} variant="meta" />
                  </div>
                ) : (
                  <span css={metaStyle} title={detail}>{detail}</span>
                )}
              </div>
            )
          })}
        </div>
      )}
      <MarqueeBox rect={marquee.rect} />
    </div>
  )
}

export default FileGrid
