import type { Id, Node } from '../../domain/types'
import type { Anchor } from '../shared/menu'
import type { Row, Sort } from './listing'
import type { RowCommands } from './row-menu'
import type { FilesViewMode } from './view-mode'

import { css } from '@emotion/react'
import { Loader2, RefreshCw, SearchX, Star, Upload } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation, useSearch } from 'wouter'

import { normalizeCrawlPath } from '../../domain/crawl'
import { allProviders, providerInfoOf } from '../../domain/providers'
import { parentOf } from '../../domain/tree'
import { isFile } from '../../domain/types'
import { useCrawl, useLibrary, useProviderUpdates, useReconcileActive, useSession } from '../context'
import Button from '../shared/button'
import FolderArt from '../shared/folder-art'
import Menu from '../shared/menu'
import { messageOf } from '../shared/message'
import LinkDialog from '../sharing/link-dialog'
import ShareDialog from '../sharing/share-dialog'
import { filesOf } from '../viewer/sequence'
import { useViewer } from '../viewer/use-viewer'
import Breadcrumb from './breadcrumb'
import { BrowseHeader, FilterBar } from './browse-controls'
import Details from './details'
import { useFileDrag } from './file-drag'
import FileGrid, { cardThumb } from './file-grid'
import FileList from './file-list'
import { filterOf } from './filter'
import { filterRows, filtersOf } from './kinds'
import { spinStyle } from './list-style'
import MoveDialog from './move-dialog'
import { dropped, pickFiles } from './pick'
import RenameDialog from './rename-dialog'
import RowMenu from './row-menu'
import SelectionBar, { ActionItems } from './selection-bar'
import { unifiedLocationOf, unifiedRows } from './unified'
import { updatingFiles, updatingForRow } from './updating'
import { useMove } from './use-move'
import { useSelection } from './use-selection'
import { useTrash } from './use-trash'
import { getFilesViewMode, setFilesViewMode } from './view-mode'

const noticeStyle = css`
  flex: none;
  margin: 0;
  padding: 0 16px 8px;
  color: var(--danger);
  font-size: 13px;
`

const workspaceStyle = css`
  display: flex;
  flex: 1;
  min-height: 0;
`

const browserStyle = css`
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
`

const emptyTitleStyle = css`
  margin: 0;
  color: var(--text);
  font-size: 19px;
  font-weight: 500;
`

const providersBarStyle = css`
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 0 16px 6px;
  overflow-x: auto;

  a {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 10px;
    border: 1px solid var(--border);
    border-radius: 6px;
    color: var(--muted);
    font-size: 12px;
    white-space: nowrap;
    transition: background 120ms;
  }

  a:hover {
    background: var(--hover-wash);
    color: var(--text);
  }

  a[aria-current='page'] {
    border-color: var(--accent);
    background: var(--accent-wash);
    color: var(--accent);
  }
`

const tagHintStyle = css`
  color: inherit;
  opacity: 0.75;
`

const syncWrapStyle = css`
  margin-left: auto;
  flex: none;
`

const updatingBarStyle = css`
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 4px 16px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  font-size: 12px;
  overflow-x: auto;
`

const updatingLeadStyle = css`
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-weight: 500;
  white-space: nowrap;

  & svg {
    color: var(--accent);
  }
`

const updatingListStyle = css`
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
`

const updatingChipStyle = css`
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
  max-width: 220px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--sunken);
  color: var(--text);
`

const updatingNameStyle = css`
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`

const updatingTagStyle = css`
  flex: none;
  color: var(--accent);
  font-size: 11px;
  font-weight: 500;
`

type Open = { rename: Node } | { move: readonly Id[] } | { share: Id, social?: boolean } | { link: Id, social?: boolean }

const NAME_SORT: Sort = { key: 'name', dir: 'asc' }
const RECENT_SORT: Sort = { key: 'date', dir: 'desc' }

const idsOf = (rows: readonly Row[]) => rows.map(row => row.node.id)

const FilesPage = ({ folderId }: { folderId: Id | null }) => {
  const session = useSession()
  const { view } = useLibrary()
  const crawl = useCrawl()
  const providerUpdates = useProviderUpdates()
  const reconcileActive = useReconcileActive()
  const [, navigate] = useLocation()
  const viewer = useViewer()
  const trash = useTrash()
  const [details, setDetails] = useState(false)
  const search = useSearch()
  const [chosenSort, setSort] = useState<Sort | null>(null)
  const [viewMode, setViewModeState] = useState<FilesViewMode>(getFilesViewMode)

  const backendsKey = useMemo(
    () => [...view.backends.values()].map(entry => JSON.stringify(entry)).sort().join('\0'),
    [view.backends],
  )

  useEffect(() => {
    void session.crawl.ensure()
  }, [session.crawl, backendsKey])

  const setViewMode = (next: FilesViewMode) => {
    setFilesViewMode(next)
    setViewModeState(next)
  }

  const { query, filters, crawledPath, providerFilter, mode, sort, rows } = useMemo(() => {
    const params = new URLSearchParams(search)
    const nextQuery = (params.get('q') ?? '').trim()
    const nextFilter = filterOf(params.get('filter'))
    const filters = filtersOf(params)
    const rawPath = params.get('path')
    const nextCrawledPath = folderId === null && rawPath ? normalizeCrawlPath(rawPath) : null
    const rawProvider = params.get('provider')
    const nextProviderFilter = rawProvider && providerInfoOf(view, rawProvider) ? rawProvider : null
    const nextMode = nextQuery === '' ? nextFilter : 'search'
    const nextSort: Sort = chosenSort ?? (nextMode === 'recent' ? RECENT_SORT : NAME_SORT)
    return {
      query: nextQuery,
      filters,
      crawledPath: nextCrawledPath,
      providerFilter: nextProviderFilter,
      mode: nextMode,
      sort: nextSort,
      rows: filterRows(unifiedRows(view, crawl, nextMode, folderId, nextCrawledPath, nextQuery, nextSort, nextProviderFilter), filters),
    }
  }, [view, crawl, folderId, search, chosenSort])

  const place = JSON.stringify([folderId, crawledPath, providerFilter, mode, query, filters])
  const [selection, dispatch] = useSelection(place, history.state?.driveReveal)
  const chosen = rows.filter(row => selection.selected.has(row.node.id))
  const [notice, setNotice] = useState<{ place: string, text: string } | null>(null)
  const [open, setOpen] = useState<Open | null>(null)
  const [menu, setMenu] = useState<{ row: Row, anchor: Anchor } | null>(null)

  const run = (work: Promise<unknown>) => {
    setNotice(null)
    work.catch((error: unknown) => setNotice({ place, text: messageOf(error) }))
  }

  const withProvider = (href: string) => {
    if (!providerFilter) return href
    const sep = href.includes('?') ? '&' : '?'
    return `${href}${sep}provider=${encodeURIComponent(providerFilter)}`
  }

  const locate = (row: Row) => {
    const parent = parentOf(view, row.node.id)
    let href = parent ? `/files/${parent}` : '/files'
    if (row.crawled) {
      const slash = row.crawled.path.lastIndexOf('/')
      if (slash >= 0) href = `/files?path=${encodeURIComponent(row.crawled.path.slice(0, slash))}`
    }
    navigate(withProvider(href), { state: { driveReveal: row.node.id } })
    dispatch({ type: 'click', id: row.node.id })
  }

  const providerHref = (id: string | null) => {
    const next = new URLSearchParams(search)
    if (id === null) next.delete('provider')
    else next.set('provider', id)
    if (id === 'fkn') next.delete('path')
    const serialized = next.toString()
    const base = folderId ? `/files/${folderId}` : '/files'
    return serialized ? `${base}?${serialized}` : base
  }

  const commands: RowCommands = {
    open: row => {
      if (row.crawled) {
        if (row.crawled.folder) navigate(withProvider(`/files?path=${encodeURIComponent(row.crawled.path)}`))
        else viewer.open(row.node.id, filesOf(rows))
        return
      }
      if (isFile(row.node)) viewer.open(row.node.id, filesOf(rows))
      else navigate(withProvider(`/files/${row.node.id}`))
    },
    locate,
    details: row => {
      dispatch({ type: 'click', id: row.node.id })
      setDetails(true)
    },
    download: picked => {
      if (picked.length === 1 && picked[0]?.crawled && !picked[0].crawled.folder) {
        run(session.crawl.download(picked[0].crawled.backendId, picked[0].crawled.path, picked[0].size ?? 0))
        return
      }
      const driveRows = picked.filter(item => !item.crawled)
      if (driveRows.length > 0) run(session.download.selection(idsOf(driveRows)))
    },
    rename: row => {
      if (!row.crawled) setOpen({ rename: row.node })
    },
    share: (row, social) => {
      if (!row.crawled) setOpen(isFile(row.node) ? { share: row.node.id, social } : { link: row.node.id, social })
    },
    move: picked => {
      const driveRows = picked.filter(item => !item.crawled)
      if (driveRows.length > 0) setOpen({ move: idsOf(driveRows) })
    },
    star: (picked, starred) => {
      const driveRows = picked.filter(item => !item.crawled)
      if (driveRows.length > 0) run(session.actions.star(idsOf(driveRows), starred))
    },
    trash: picked => {
      const driveRows = picked.filter(item => !item.crawled)
      if (driveRows.length === 0 || driveRows.length !== picked.length) return
      dispatch({ type: 'clear' })
      run(trash(idsOf(driveRows)))
    },
  }

  const move = useMove()
  const drag = useFileDrag(
    chosen,
    (target, transfer) => run(dropped(transfer).then(picked => session.uploads.add(picked, target))),
    (ids, target) => {
      dispatch({ type: 'clear' })
      run(move(ids, target))
    },
  )

  const hasCrawled = chosen.some(row => row.crawled !== undefined)
  const single = chosen.length === 1 ? chosen[0] : undefined
  const allStarred = chosen.length > 0 && chosen.every(row => row.node.starred)
  const canDownloadSelection = !hasCrawled || (single !== undefined && !single.crawled?.folder)
  const actions = hasCrawled
    ? canDownloadSelection
      ? [{ label: 'Download', run: () => commands.download(chosen) }]
      : [{ label: 'Details', run: () => setDetails(true) }]
    : [
        { label: 'Download', run: () => commands.download(chosen) },
        ...(single ? [{ label: 'Share', run: () => commands.share(single) }] : []),
        { label: 'Move', run: () => commands.move(chosen) },
        { label: allStarred ? 'Unstar' : 'Star', run: () => commands.star(chosen, !allStarred) },
        { label: 'Move to trash', run: () => commands.trash(chosen) },
      ]
  const providers = allProviders(view)
  const syncing = [...crawl.status.values()].some(state => state === 'crawling')
  const updating = useMemo(
    () => updatingFiles(view, providerUpdates, reconcileActive),
    [view, providerUpdates, reconcileActive],
  )

  const title = mode === 'search' ? 'Search results' : mode === 'recent' ? 'Recent' : mode === 'starred' ? 'Starred'
    : crawledPath?.split('/').at(-1) ?? (folderId ? view.nodes.get(folderId)?.name : null) ?? 'Files'
  const filtered = !!(filters.type || filters.modified || providerFilter)
  const empty = mode === 'all' && !filtered ? (
    <>
      <FolderArt />
      <p css={emptyTitleStyle}>This folder is empty</p>
      {crawledPath === null ? (
        <Button
          kind="primary"
          css={{ height: 40, paddingInline: 18, borderRadius: 22 }}
          onClick={() => run(pickFiles().then(picked => (picked.length > 0 ? session.uploads.add(picked, folderId) : undefined)))}
        >
          <Upload size={17} aria-hidden />Upload files
        </Button>
      ) : null}
    </>
  ) : (
    <>
      {mode === 'starred' && !filtered ? <Star size={40} aria-hidden /> : <SearchX size={40} aria-hidden />}
      <p css={emptyTitleStyle}>{!filtered && mode === 'starred' ? 'No starred items' : !filtered && mode === 'recent' ? 'No recent files' : 'Nothing found'}</p>
    </>
  )

  const listProps = {
    label: 'Files',
    rows,
    location: mode === 'all' && providerFilter === null ? undefined : (row: Row) => unifiedLocationOf(view, row),
    updatingFor: (row: Row) => updatingForRow(row, updating),
    selection,
    dispatch,
    onOpen: commands.open,
    onMenu: (row: Row, anchor: Anchor) => setMenu({ row, anchor }),
    onStar: (row: Row) => commands.star([row], !row.node.starred),
    onShare: commands.share,
    onLocate: locate,
    showProviders: view.backends.size > 0,
    onDownload: (row: Row) => commands.download([row]),
    onDelete: () => commands.trash(chosen),
    onRename: (active: Row) => commands.rename(single ?? active),
    drag: crawledPath === null ? drag : undefined,
    parent: folderId,
    empty,
  }

  return (
    <div css={workspaceStyle}>
      <div css={browserStyle}>
        <BrowseHeader
          mode={viewMode}
          onMode={setViewMode}
          sort={sort}
          onSort={setSort}
          details={details}
          onDetails={() => setDetails(!details)}
        >
          {mode === 'all'
            ? <Breadcrumb folderId={folderId} crawledPath={crawledPath} providerFilter={providerFilter} drag={drag} onMenu={(row, anchor) => setMenu({ row, anchor })} />
            : <h1>{title}</h1>}
        </BrowseHeader>
        {chosen.length > 0 ? (
          <SelectionBar
            count={chosen.length}
            onClear={() => dispatch({ type: 'clear' })}
            actions={actions}
          />
        ) : <FilterBar filters={filters} />}
        {view.backends.size > 0 ? (
          <nav css={providersBarStyle} aria-label="Providers">
            <Link href={providerHref(null)} aria-current={providerFilter === null ? 'page' : undefined}>All</Link>
            {providers.map(provider => (
              <Link
                key={provider.id}
                href={providerHref(provider.id)}
                aria-current={providerFilter === provider.id ? 'page' : undefined}
              >
                <span>{provider.name}</span>
                <span css={tagHintStyle}>{provider.tag}</span>
              </Link>
            ))}
            <span css={syncWrapStyle}>
              <Button kind="quiet" disabled={syncing} onClick={() => void session.crawl.refresh()}>
                <RefreshCw size={13} aria-hidden />
                {syncing ? 'Syncing' : 'Sync'}
              </Button>
            </span>
          </nav>
        ) : null}
        {updating.length > 0 ? (
          <div role="status" aria-live="polite" aria-label="Updating files" data-updating-bar css={updatingBarStyle}>
            <span css={updatingLeadStyle}>
              <Loader2 size={14} css={spinStyle} aria-hidden />
              <span>Updating</span>
            </span>
            <ul css={updatingListStyle}>
              {updating.map(item => (
                <li key={item.key} css={updatingChipStyle} title={`${item.name} (${item.providerName})`}>
                  <span css={updatingNameStyle}>{item.name}</span>
                  <span css={updatingTagStyle}>{item.providerTag}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {notice?.place === place ? <p role="alert" css={noticeStyle}>{notice.text}</p> : null}
        {viewMode === 'grid'
          ? <FileGrid {...listProps} thumbOf={row => cardThumb(view, row)} />
          : <FileList {...listProps} sort={sort} onSort={setSort} dateLabel="Modified" />}
      </div>
      {details ? <Details title={title} rows={rows} chosen={chosen} onClose={() => setDetails(false)} onLocate={locate} /> : null}
      {menu && chosen.length > 1 && selection.selected.has(menu.row.node.id) ? (
        <Menu anchor={menu.anchor} label={`${chosen.length} selected`} onClose={() => setMenu(null)}>
          <ActionItems actions={actions} />
        </Menu>
      ) : menu ? (
        <RowMenu
          row={menu.row}
          current={menu.row.node.id === folderId}
          anchor={menu.anchor}
          commands={commands}
          onError={text => setNotice({ place, text })}
          onClose={() => setMenu(null)}
        />
      ) : null}
      {open && 'rename' in open ? <RenameDialog node={open.rename} onClose={() => setOpen(null)} /> : null}
      {open && 'move' in open ? <MoveDialog ids={open.move} onClose={() => setOpen(null)} /> : null}
      {open && 'share' in open ? <ShareDialog id={open.share} social={open.social} onClose={() => setOpen(null)} /> : null}
      {open && 'link' in open ? <LinkDialog kind="folder" target={open.link} social={open.social} onClose={() => setOpen(null)} /> : null}
    </div>
  )
}

export default FilesPage
