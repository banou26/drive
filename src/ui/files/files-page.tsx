import type { Listed } from '../../app/listed'
import type { Id } from '../../domain/types'
import type { Anchor } from '../shared/menu'
import type { Row, Sort } from './listing'
import type { RowCommands } from './row-menu'
import type { FilesViewMode } from './view-mode'

import { css } from '@emotion/react'
import { Loader2, RefreshCw, SearchX, Star, Upload } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation, useSearch } from 'wouter'

import { crawledFolderId, normalizeCrawlPath, parseCrawledFolderId } from '../../domain/crawl'
import { allProviders, providerInfoOf } from '../../domain/providers'
import { isFile } from '../../domain/types'
import { useCrawl, useLibrary, useProviderUpdates, useReconcileActive, useSession } from '../context'
import Button from '../shared/button'
import ConfirmDialog from '../shared/confirm-dialog'
import { useFeedback } from '../shared/feedback'
import FolderArt from '../shared/folder-art'
import { forGood, itemsText } from '../shared/format'
import Menu from '../shared/menu'
import { messageOf } from '../shared/message'
import LinkDialog from '../sharing/link-dialog'
import ShareDialog from '../sharing/share-dialog'
import { filesOf } from '../viewer/sequence'
import { useViewer } from '../viewer/use-viewer'
import Viewer from '../viewer/viewer'
import Breadcrumb from './breadcrumb'
import { BrowseHeader, FilterBar } from './browse-controls'
import Details from './details'
import { useFileDrag } from './file-drag'
import FileGrid, { cardThumb } from './file-grid'
import FileList from './file-list'
import { filterOf } from './filter'
import { filterRows, filtersOf } from './kinds'
import { spinStyle } from './list-style'
import { deletionOf, listedOf, ownIds, parentOfRow } from './listed'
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

const crawlErrorBarStyle = css`
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
  min-height: 36px;
  padding: 6px 16px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  color: var(--danger);
  font-size: 13px;
`

const crawlErrorItemStyle = css`
  display: inline-flex;
  align-items: center;
  gap: 8px;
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

type Open =
  | { rename: Row }
  | { move: readonly Row[] }
  | { share: Id, social?: boolean }
  | { link: Id, social?: boolean }
  | { remove: readonly Row[], files: readonly Listed[], lost: number, label: string }

const NAME_SORT: Sort = { key: 'name', dir: 'asc' }
const RECENT_SORT: Sort = { key: 'date', dir: 'desc' }

const FilesPage = ({ folderId }: { folderId: Id | null }) => {
  const session = useSession()
  const { view } = useLibrary()
  const crawl = useCrawl()
  const providerUpdates = useProviderUpdates()
  const reconcileActive = useReconcileActive()
  const [, navigate] = useLocation()
  const viewer = useViewer()
  const trash = useTrash()
  const notify = useFeedback()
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

  useEffect(() => {
    const stops = [...view.backends.values()]
      .filter(entry => entry.kind === 'site')
      .map(entry => session.storage.watch(entry.id, () => void session.crawl.ensure()))
    return () => {
      for (const stop of stops) stop()
    }
  }, [session.storage, session.crawl, view.backends])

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
  const [open, setOpen] = useState<Open | null>(null)
  const [menu, setMenu] = useState<{ row: Row, anchor: Anchor } | null>(null)

  // Told on whatever page is shown by then: files on added storage can take minutes.
  const run = (work: Promise<unknown>) => {
    work.catch((error: unknown) => notify({ text: messageOf(error), error: true }))
  }

  const hrefOf = (folder: Id | null) => {
    const path = folder === null ? null : parseCrawledFolderId(folder)
    const params = new URLSearchParams({ ...(path === null ? {} : { path }), ...(providerFilter ? { provider: providerFilter } : {}) })
    return `/files${folder !== null && path === null ? `/${folder}` : ''}${params.size > 0 ? `?${params}` : ''}`
  }

  const locate = (row: Row) => {
    navigate(hrefOf(parentOfRow(view, row)), { state: { driveReveal: row.node.id } })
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

  const remove = (picked: readonly Row[], files: readonly Listed[], isTrashed: boolean) => {
    dispatch({ type: 'clear' })
    const own = ownIds(picked)
    run(Promise.all([trash(own), session.listed.remove(files)]).then(() => {
      const names = new Set(files.map(({ backendId }) => providerInfoOf(view, backendId)?.name))
      if (isTrashed && own.length === 0) notify({ text: `${itemsText(picked.length)} moved to the trash of ${[...names].join(' and ')}` })
    }))
  }

  const commands: RowCommands = {
    open: row => (isFile(row.node) ? viewer.open(row.node.id) : navigate(hrefOf(row.node.id))),
    locate,
    details: row => {
      dispatch({ type: 'click', id: row.node.id })
      setDetails(true)
    },
    download: picked => {
      if (picked.length === 1 && picked[0]?.crawled && !picked[0].crawled.folder) {
        run(session.crawl.download(picked[0].crawled.backendId, picked[0].crawled.path))
        return
      }
      const own = ownIds(picked)
      if (own.length > 0) run(session.download.selection(own))
    },
    rename: row => setOpen({ rename: row }),
    share: (row, social) => setOpen(isFile(row.node) ? { share: row.node.id, social } : { link: row.node.id, social }),
    move: picked => setOpen({ move: picked }),
    copy: row => {
      const [listed] = listedOf([row])
      run(listed ? session.listed.copy(listed) : session.listed.duplicate(row.node.id))
    },
    star: (picked, starred) => run(Promise.all([
      session.actions.star(ownIds(picked), starred),
      session.listed.take(listedOf(picked), { starred }),
    ])),
    trash: picked => {
      if (picked.length === 0) return
      const { files, lost, label } = deletionOf(view, crawl, picked)
      if (lost > 0) setOpen({ remove: picked, files, lost, label })
      else remove(picked, files, true)
    },
  }

  const move = useMove()
  const drag = useFileDrag(
    chosen,
    (target, transfer) => run(dropped(transfer).then(picked => session.uploads.add(picked, target))),
    (picked, target) => {
      dispatch({ type: 'clear' })
      run(move(picked, target))
    },
  )

  const hasListed = chosen.some(row => row.crawled)
  const hasListedFolder = chosen.some(row => row.crawled?.folder)
  const single = chosen.length === 1 ? chosen[0] : undefined
  const allStarred = chosen.length > 0 && chosen.every(row => row.node.starred)
  const actions = [
    ...(!hasListed || (single && !hasListedFolder) ? [{ label: 'Download', run: () => commands.download(chosen) }] : []),
    ...(single && !hasListedFolder ? [{ label: 'Share', run: () => commands.share(single) }] : []),
    { label: 'Move', run: () => commands.move(chosen) },
    ...(hasListedFolder ? [] : [{ label: allStarred ? 'Unstar' : 'Star', run: () => commands.star(chosen, !allStarred) }]),
    { label: deletionOf(view, crawl, chosen).label, run: () => commands.trash(chosen) },
  ]
  const providers = allProviders(view)
  const syncing = [...crawl.status.values()].some(state => state === 'crawling')
  const syncingCurrent = providerFilter === 'fkn' ? false
    : providerFilter !== null ? crawl.status.get(providerFilter) === 'crawling' : syncing
  const failedCrawls = [...crawl.errors.entries()].flatMap(([id, text]) => {
    if (crawl.status.get(id) !== 'error') return []
    if (providerFilter !== null && providerFilter !== id) return []
    const info = providerInfoOf(view, id)
    return info ? [{ id, name: info.name, text }] : []
  })
  const updating = useMemo(
    () => updatingFiles(view, providerUpdates, reconcileActive),
    [view, providerUpdates, reconcileActive],
  )

  const title = mode === 'search' ? 'Search results' : mode === 'recent' ? 'Recent' : mode === 'starred' ? 'Starred'
    : crawledPath?.split('/').at(-1) ?? (folderId ? view.nodes.get(folderId)?.name : null) ?? 'Files'
  const hasFilters = !!(filters.type || filters.modified)
  const filtered = !!(hasFilters || providerFilter)
  const empty = mode === 'all' && !hasFilters && syncingCurrent ? (
    <>
      <Loader2 size={32} css={spinStyle} aria-hidden />
      <p css={emptyTitleStyle}>
        {providerFilter ? `Syncing ${providerInfoOf(view, providerFilter)?.name ?? 'files'}` : 'Syncing files'}
      </p>
    </>
  ) : mode === 'all' && !filtered ? (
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
    drag,
    parent: crawledPath === null ? folderId : crawledFolderId(crawledPath),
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
                <RefreshCw size={13} css={syncing ? spinStyle : undefined} aria-hidden />
                {syncing ? 'Syncing' : 'Sync'}
              </Button>
            </span>
          </nav>
        ) : null}
        {failedCrawls.length > 0 ? (
          <div role="alert" css={crawlErrorBarStyle}>
            {failedCrawls.map(item => (
              <span key={item.id} css={crawlErrorItemStyle}>
                <span>{`${item.name}: ${item.text}`}</span>
                <Button kind="quiet" onClick={() => void session.crawl.refresh(item.id).catch(() => {})}>Retry</Button>
              </span>
            ))}
          </div>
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
          onClose={() => setMenu(null)}
        />
      ) : null}
      {open && 'rename' in open ? <RenameDialog row={open.rename} onRenamed={(from, to) => dispatch({ type: 'rename', from, to })} onClose={() => setOpen(null)} /> : null}
      {open && 'move' in open ? (
        <MoveDialog
          items={open.move}
          onMove={target => {
            const work = move(open.move, target)
            run(work)
            return work
          }}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {open && 'remove' in open ? (
        <ConfirmDialog
          title={open.label}
          sentence={forGood(open.lost)}
          confirm={open.label}
          onConfirm={async () => remove(open.remove, open.files, false)}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {open && 'share' in open ? <ShareDialog id={open.share} social={open.social} onClose={() => setOpen(null)} /> : null}
      {open && 'link' in open ? <LinkDialog kind="folder" target={open.link} social={open.social} onClose={() => setOpen(null)} /> : null}
      <Viewer viewer={viewer} sequence={() => filesOf(rows)} />
    </div>
  )
}

export default FilesPage
