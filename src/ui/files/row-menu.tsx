import type { ProviderInfo } from '../../domain/providers'
import type { Anchor } from '../shared/menu'
import type { Row } from './listing'

import { css } from '@emotion/react'
import {
  Check, ChevronRight, Copy, Download, FolderInput, FolderOpen, HardDrive, Info, Link2, Loader2,
  Pencil, Send, Share2, SquareArrowOutUpRight, Star, StarOff, Trash2,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { adoptedNodeOf } from '../../domain/crawl'
import { allProviders, contentProviders } from '../../domain/providers'
import { exposure } from '../../domain/share-manifest'
import { FKN_BACKEND, isFile } from '../../domain/types'
import { useCrawl, useLibrary, useProviderUpdates, useReconcileActive, useSession } from '../context'
import { useFeedback } from '../shared/feedback'
import Menu from '../shared/menu'
import MenuItem from '../shared/menu-item'
import { messageOf } from '../shared/message'
import { linkState } from '../sharing/links'
import { linkOf } from '../sharing/share-link'
import { sendToSocial } from '../sharing/social-share'
import { spinStyle } from './list-style'
import { deletionOf } from './listed'

export type RowCommands = {
  open: (row: Row) => void
  download: (rows: readonly Row[]) => void
  rename: (row: Row) => void
  share: (row: Row, social?: boolean) => void
  locate: (row: Row) => void
  details: (row: Row) => void
  move: (rows: readonly Row[]) => void
  copy: (row: Row) => void
  star: (rows: readonly Row[], starred: boolean) => void
  trash: (rows: readonly Row[]) => void
}

const subTriggerStyle = css`
  display: flex;
  align-items: center;
  gap: 12px;

  > svg:last-child { margin-left: auto; }
  width: 100%;
  height: 36px;
  padding: 0 12px;

  @media (pointer: coarse) {
    height: 44px;
  }
  border: 0;
  border-radius: 6px;
  background: transparent;
  font-size: 14px;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;

  &:hover, &:focus, &[aria-expanded='true'] {
    background: var(--hover-wash);
    outline: none;
  }

  &:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
`

const submenuStyle = css`
  position: fixed;
  z-index: 21;
  min-width: 220px;
  max-width: min(300px, calc(100vw - 16px));
  max-height: calc(100dvh - 16px);
  overflow-y: auto;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--elevated);
  box-shadow: var(--shadow);
`

const checkRowStyle = css`
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 36px;
  padding: 0 12px;

  @media (pointer: coarse) {
    height: 44px;
  }
  border: 0;
  border-radius: 6px;
  background: transparent;
  font-size: 14px;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;

  &:hover:not(:disabled):not([aria-disabled='true']), &:focus:not(:disabled):not([aria-disabled='true']) {
    background: var(--hover-wash);
    outline: none;
  }

  &:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }

  &:disabled, &[aria-disabled='true'] {
    opacity: 0.55;
    cursor: default;
  }
`

const boxStyle = css`
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border: 1px solid var(--border-ctrl);
  border-radius: 4px;
  color: var(--accent-ink);

  [aria-checked='true'] & {
    border-color: var(--accent);
    background: var(--accent);
  }

  [data-updating='true'][aria-checked='false'] & {
    border-color: var(--accent);
    color: var(--accent);
  }
`

const labelTextStyle = css`
  overflow: hidden;
  text-overflow: ellipsis;
`

const tagStyle = css`
  margin-left: auto;
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--sunken);
  color: var(--muted);
  font-size: 11px;
`

const noteStyle = css`
  margin: 2px 6px 4px;
  color: var(--muted);
  font-size: 12px;
`

const errorStyle = css`
  margin: 2px 6px 4px;
  color: var(--danger);
  font-size: 12px;
`

const placeSubmenu = (trigger: HTMLElement, width: number, height: number) => {
  const box = trigger.getBoundingClientRect()
  const rightSpace = innerWidth - 8 - (box.right + 4)
  const left = rightSpace >= width || box.left - 4 < width
    ? Math.min(innerWidth - width - 8, box.right + 4)
    : Math.max(8, box.left - width - 4)
  const top = Math.max(8, Math.min(box.top - 4, innerHeight - height - 8))
  return { left, top }
}

const ProviderChecklist = ({
  anchor,
  focusFirst,
  providers,
  hostedIds,
  exposedOnFkn,
  busy,
  error,
  onToggle,
  onClose,
}: {
  anchor: HTMLElement
  focusFirst: boolean
  providers: readonly ProviderInfo[]
  hostedIds: ReadonlySet<string>
  exposedOnFkn: boolean
  busy: string | null
  error: string | null
  onToggle: (id: string, checked: boolean) => void
  onClose: () => void
}) => {
  const ref = useRef<HTMLDivElement>(null)
  const focusedRef = useRef(false)
  const closingRef = useRef(false)
  const latestClose = useRef(onClose)
  const [pos, setPos] = useState<{ left: number, top: number } | null>(null)

  useEffect(() => {
    latestClose.current = onClose
  })

  useEffect(() => {
    const onDocKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || closingRef.current) return
      closingRef.current = true
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      latestClose.current()
    }
    document.addEventListener('keydown', onDocKey, true)
    return () => document.removeEventListener('keydown', onDocKey, true)
  }, [])

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setPos(placeSubmenu(anchor, el.offsetWidth, el.offsetHeight))
  }, [anchor, providers.length, error, busy])

  useEffect(() => {
    if (!focusFirst || !pos || focusedRef.current) return
    focusedRef.current = true
    const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]:not(:disabled)') ?? [])]
    items[0]?.focus()
  }, [focusFirst, pos])

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]:not(:disabled)') ?? [])]
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    const go = (index: number) => items[(index + items.length) % Math.max(1, items.length)]?.focus()
    if (event.key === 'ArrowDown' && items.length > 0) go(at + 1)
    else if (event.key === 'ArrowUp' && items.length > 0) go(at < 0 ? -1 : at - 1)
    else if (event.key === 'Home' && items.length > 0) go(0)
    else if (event.key === 'End' && items.length > 0) go(-1)
    else if ((event.key === 'ArrowLeft' || event.key === 'Escape') && !closingRef.current) {
      closingRef.current = true
      onClose()
    } else return
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <div
      ref={ref}
      role="menu"
      aria-label="Providers"
      css={submenuStyle}
      style={pos ?? { visibility: 'hidden', left: 0, top: 0 }}
      onKeyDown={onKeyDown}
    >
      {providers.map(provider => {
        const checked = hostedIds.has(provider.id)
        const updating = busy === provider.id
        const onlyHost = checked && hostedIds.size <= 1
        const linkLocked = checked && provider.id === FKN_BACKEND && exposedOnFkn
        const locked = onlyHost || linkLocked
        const title = onlyHost
          ? 'A file must be kept on at least one storage.'
          : linkLocked ? 'Stop sharing this file before removing it from FKN Storage.' : undefined
        return (
          <button
            key={provider.id}
            type="button"
            role="menuitemcheckbox"
            aria-checked={checked}
            aria-busy={updating || undefined}
            aria-disabled={busy !== null && !locked ? true : undefined}
            data-updating={updating || undefined}
            disabled={locked}
            title={title}
            tabIndex={-1}
            css={checkRowStyle}
            onClick={() => {
              if (busy === null) onToggle(provider.id, checked)
            }}
          >
            <span css={boxStyle} aria-hidden>
              {updating ? <Loader2 size={12} css={spinStyle} /> : checked ? <Check size={12} strokeWidth={3} /> : null}
            </span>
            <span css={labelTextStyle}>{provider.name}</span>
            <span css={tagStyle}>{provider.tag}</span>
          </button>
        )
      })}
      {busy ? <p css={noteStyle} role="status">Updating replicas...</p> : null}
      {error ? <p css={errorStyle} role="alert">{error}</p> : null}
      {hostedIds.size <= 1 && !busy && !error ? <p css={noteStyle}>Keep at least one provider</p> : null}
    </div>
  )
}

type Props = { row: Row, anchor: Anchor, commands: RowCommands, current?: boolean, onClose: () => void }

const RowMenu = ({ row, anchor, commands, current, onClose }: Props) => {
  const session = useSession()
  const notify = useFeedback()
  const { view } = useLibrary()
  const crawl = useCrawl()
  const providerUpdates = useProviderUpdates()
  const reconcileActive = useReconcileActive()
  const [providersMenu, setProvidersMenu] = useState<{ anchor: HTMLElement, focusFirst: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const crawled = row.crawled
  const isListedFolder = crawled?.folder === true
  const showProviders = view.backends.size > 0 && (crawled ? !crawled.folder : isFile(row.node))
  const folderLink = !crawled && !isFile(row.node) ? linkState(view, 'folder', row.node.id) : null
  const link = folderLink && 'live' in folderLink ? session.shares.url(folderLink.live) : linkOf(view, row.node.id)
  const send = () => {
    if (!link) return commands.share(row, true)
    sendToSocial(link, row.node.name, outcome => {
      if (outcome.error) notify({ text: outcome.error, error: true })
      else if (outcome.sent) notify({ text: 'Sent to Social' })
    }, session.shares.social)
  }
  const copy = () => {
    if (!link || !navigator.clipboard) return commands.share(row)
    void navigator.clipboard.writeText(link).then(
      () => notify({ text: 'Link copied' }),
      () => commands.share(row),
    )
  }
  const activeFileId = !crawled && isFile(row.node)
    ? row.node.id
    : crawled && !crawled.folder
      ? (adoptedNodeOf(view, crawled.backendId, crawled.path)?.id ?? null)
      : null
  const activeNode = activeFileId ? view.nodes.get(activeFileId) : undefined
  const activeContent = activeNode && isFile(activeNode) ? view.contents.get(activeNode.contentId) : undefined

  const hostedIds = new Set<string>(
    activeContent
      ? contentProviders(view, activeContent).map(provider => provider.id)
      : crawled && !crawled.folder ? [crawled.backendId] : [],
  )
  const exposedOnFkn = activeContent ? exposure(view).has(activeContent.id) : false
  const providers = allProviders(view)
  const activeUpdate = providerUpdates.find(item =>
    item.rowId === row.node.id
    || (activeFileId !== null && item.rowId === activeFileId)
    || (activeContent !== undefined && item.contentId === activeContent.id))
  const busy = activeUpdate?.backendId ?? (activeContent ? reconcileActive.get(activeContent.id) ?? null : null)

  const toggleProvider = (targetId: string, currentlyChecked: boolean) => {
    if (busy !== null) return
    setError(null)
    const work = activeFileId
      ? session.providers.set(activeFileId, targetId, !currentlyChecked)
      : crawled && !crawled.folder && !currentlyChecked
        ? session.listed.take([crawled]).then(([id]) => (id === undefined ? undefined : session.providers.set(id, targetId, true)))
        : null
    if (!work) return
    void work.catch((failure: unknown) => {
      const text = messageOf(failure)
      if (mountedRef.current) setError(text)
      else notify({ text, error: true })
    })
  }

  const closeSubmenu = () => {
    setProvidersMenu(null)
    triggerRef.current?.focus()
  }

  return (
    <Menu anchor={anchor} label={row.node.name} onClose={onClose}>
      {current ? null : <MenuItem onSelect={() => commands.open(row)}><SquareArrowOutUpRight size={17} aria-hidden />Open</MenuItem>}
      {!isListedFolder ? <MenuItem onSelect={() => commands.download([row])}><Download size={17} aria-hidden />Download</MenuItem> : null}
      <MenuItem onSelect={() => commands.rename(row)}><Pencil size={17} aria-hidden />Rename</MenuItem>
      <hr />
      {!isListedFolder ? (
        <>
          <MenuItem onSelect={() => commands.share(row)}><Share2 size={17} aria-hidden />Share</MenuItem>
          {link ? <MenuItem onSelect={copy}><Link2 size={17} aria-hidden />Copy link</MenuItem> : null}
          {!folderLink || 'live' in folderLink ? (
            <MenuItem onSelect={send}><Send size={17} aria-hidden />Send to Social</MenuItem>
          ) : null}
          <hr />
        </>
      ) : null}
      <MenuItem onSelect={() => commands.move([row])}><FolderInput size={17} aria-hidden />Move</MenuItem>
      {isFile(row.node) ? <MenuItem onSelect={() => commands.copy(row)}><Copy size={17} aria-hidden />Make a copy</MenuItem> : null}
      {!isListedFolder ? (
        <MenuItem onSelect={() => commands.star([row], !row.node.starred)}>
          {row.node.starred ? <StarOff size={17} aria-hidden /> : <Star size={17} aria-hidden />}
          {row.node.starred ? 'Unstar' : 'Star'}
        </MenuItem>
      ) : null}
      {showProviders ? (
        <button
          ref={triggerRef}
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={providersMenu !== null}
          tabIndex={-1}
          css={subTriggerStyle}
          onMouseEnter={event => setProvidersMenu(current => current ?? { anchor: event.currentTarget, focusFirst: false })}
          onClick={event => setProvidersMenu({ anchor: event.currentTarget, focusFirst: true })}
          onKeyDown={event => {
            if (event.key === 'ArrowRight') {
              event.preventDefault()
              event.stopPropagation()
              setProvidersMenu({ anchor: event.currentTarget, focusFirst: true })
            }
          }}
        >
          <HardDrive size={17} aria-hidden />
          <span>Providers</span>
          <ChevronRight size={14} aria-hidden />
        </button>
      ) : null}
      <MenuItem onSelect={() => commands.locate(row)}><FolderOpen size={17} aria-hidden />Show in folder</MenuItem>
      {current ? null : <MenuItem onSelect={() => commands.details(row)}><Info size={17} aria-hidden />Details</MenuItem>}
      <hr />
      <MenuItem onSelect={() => commands.trash([row])}><Trash2 size={17} aria-hidden />{deletionOf(view, crawl, [row]).label}</MenuItem>
      {showProviders && providersMenu ? (
        <ProviderChecklist
          anchor={providersMenu.anchor}
          focusFirst={providersMenu.focusFirst}
          providers={providers}
          hostedIds={hostedIds}
          exposedOnFkn={exposedOnFkn}
          busy={busy}
          error={error}
          onToggle={toggleProvider}
          onClose={closeSubmenu}
        />
      ) : null}
    </Menu>
  )
}

export default RowMenu
