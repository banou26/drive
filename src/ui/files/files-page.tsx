import type { FilterLink } from './filter'
import type { Id, Node } from '../../domain/types'
import type { Anchor } from '../shared/menu'
import type { Row, Sort } from './listing'
import type { RowCommands } from './row-menu'
import type { FilesViewMode } from './view-mode'

import { css, keyframes } from '@emotion/react'
import { LayoutGrid, List, Loader2, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation, useSearch } from 'wouter'

import { normalizeCrawlPath } from '../../domain/crawl'
import { allProviders, providerInfoOf } from '../../domain/providers'
import { isFile } from '../../domain/types'
import { useCrawl, useLibrary, useProviderUpdates, useReconcile, useSession } from '../context'
import Button from '../shared/button'
import { messageOf } from '../shared/message'
import LinkDialog from '../sharing/link-dialog'
import ShareDialog from '../sharing/share-dialog'
import { filesOf } from '../viewer/sequence'
import { useViewer } from '../viewer/use-viewer'
import Breadcrumb from './breadcrumb'
import FileGrid from './file-grid'
import FileList from './file-list'
import FilterLinks, { filterOf } from './filter'
import MoveDialog from './move-dialog'
import { dropped, pickFiles } from './pick'
import RenameDialog from './rename-dialog'
import RowMenu from './row-menu'
import SelectionBar from './selection-bar'
import Toolbar from './toolbar'
import { unifiedLocationOf, unifiedRows } from './unified'
import { updatingFiles, updatingForRow } from './updating'
import { useSelection } from './use-selection'
import { getFilesViewMode, setFilesViewMode } from './view-mode'

const noticeStyle = css`
  flex: none;
  margin: 0;
  padding: 0 16px 8px;
  color: var(--danger);
  font-size: 13px;
`

const viewSwitchStyle = css`
  display: flex;
  flex: none;
  padding: 2px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;

  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 26px;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
    transition: background 120ms;
  }

  button:hover {
    background: var(--hover-wash);
    color: var(--text);
  }

  button[aria-pressed='true'] {
    background: var(--accent-wash);
    color: var(--accent);
  }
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

const spin = keyframes`
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
`

const spinStyle = css`
  flex: none;
  color: var(--accent);
  animation: ${spin} 0.9s linear infinite;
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

type Open = { rename: Node } | { move: readonly Id[] } | { share: Id } | { link: Id }

const NAME_SORT: Sort = { key: 'name', dir: 'asc' }
const RECENT_SORT: Sort = { key: 'date', dir: 'desc' }

const idsOf = (rows: readonly Row[]) => rows.map(row => row.node.id)

const FilesPage = ({ folderId }: { folderId: Id | null }) => {
  const session = useSession()
  const { view } = useLibrary()
  const crawl = useCrawl()
  const providerUpdates = useProviderUpdates()
  const reconcile = useReconcile()
  const [, navigate] = useLocation()
  const viewer = useViewer()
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

  const { query, filter, crawledPath, providerFilter, mode, sort, rows } = useMemo(() => {
    const params = new URLSearchParams(search)
    const nextQuery = (params.get('q') ?? '').trim()
    const nextFilter = filterOf(params.get('filter'))
    const rawPath = params.get('path')
    const nextCrawledPath = folderId === null && rawPath ? normalizeCrawlPath(rawPath) : null
    const rawProvider = params.get('provider')
    const nextProviderFilter = rawProvider && providerInfoOf(view, rawProvider) ? rawProvider : null
    const nextMode = nextQuery === '' ? nextFilter : 'search'
    const nextSort: Sort = chosenSort ?? (nextMode === 'recent' ? RECENT_SORT : NAME_SORT)
    return {
      query: nextQuery,
      filter: nextFilter,
      crawledPath: nextCrawledPath,
      providerFilter: nextProviderFilter,
      mode: nextMode,
      sort: nextSort,
      rows: unifiedRows(view, crawl, nextMode, folderId, nextCrawledPath, nextQuery, nextSort, nextProviderFilter),
    }
  }, [view, crawl, folderId, search, chosenSort])

  const place = `${folderId ?? ''}:${crawledPath ?? ''}:${providerFilter ?? ''}:${mode}:${query}`
  const [selection, dispatch] = useSelection(place)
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

  const filterLinks: FilterLink[] | undefined = providerFilter
    ? [
        ['all', 'All', withProvider('/files')],
        ['starred', 'Starred', withProvider('/files?filter=starred')],
        ['recent', 'Recent', withProvider('/files?filter=recent')],
      ]
    : undefined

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
    share: row => {
      if (!row.crawled) setOpen(isFile(row.node) ? { share: row.node.id } : { link: row.node.id })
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
      if (driveRows.length === 0) return
      dispatch({ type: 'clear' })
      run(session.actions.trash(idsOf(driveRows)))
    },
  }

  const upload = (target: Id | null, transfer: DataTransfer) =>
    run(dropped(transfer).then(picked => session.uploads.add(picked, target ?? folderId)))

  const hasCrawled = chosen.some(row => row.crawled !== undefined)
  const single = chosen.length === 1 ? chosen[0] : undefined
  const allStarred = chosen.length > 0 && chosen.every(row => row.node.starred)
  const canDownloadSelection = !hasCrawled || (single !== undefined && !single.crawled?.folder)
  const providers = allProviders(view)
  const syncing = [...crawl.status.values()].some(state => state === 'crawling')
  const updating = useMemo(
    () => updatingFiles(view, providerUpdates, reconcile.active),
    [view, providerUpdates, reconcile.active],
  )

  const empty = crawledPath !== null
    ? 'This folder is empty'
    : mode === 'all' && !providerFilter
      ? (
        <>
          This folder is empty
          <Button
            onClick={() => run(pickFiles().then(picked => (picked.length > 0 ? session.uploads.add(picked, folderId) : undefined)))}
          >
            Upload files
          </Button>
        </>
      )
      : 'Nothing found'

  return (
    <>
      {chosen.length > 0 ? (
        <SelectionBar
          count={chosen.length}
          onClear={() => dispatch({ type: 'clear' })}
          actions={hasCrawled ? (
            canDownloadSelection ? [{ label: 'Download', run: () => commands.download(chosen) }] : []
          ) : [
            { label: 'Download', run: () => commands.download(chosen) },
            ...(single ? [{ label: 'Share', run: () => commands.share(single) }] : []),
            { label: 'Move', run: () => commands.move(chosen) },
            { label: allStarred ? 'Unstar' : 'Star', run: () => commands.star(chosen, !allStarred) },
            { label: 'Move to trash', run: () => commands.trash(chosen) },
          ]}
        />
      ) : (
        <Toolbar>
          {mode === 'all'
            ? <Breadcrumb folderId={folderId} crawledPath={crawledPath} providerFilter={providerFilter} onDrop={upload} />
            : null}
          <FilterLinks current={mode === 'search' ? null : filter} links={filterLinks} />
          <div css={viewSwitchStyle} role="group" aria-label="View">
            <button type="button" aria-label="List view" title="List view" aria-pressed={viewMode === 'list'} onClick={() => setViewMode('list')}>
              <List size={15} aria-hidden />
            </button>
            <button type="button" aria-label="Grid view" title="Grid view" aria-pressed={viewMode === 'grid'} onClick={() => setViewMode('grid')}>
              <LayoutGrid size={15} aria-hidden />
            </button>
          </div>
        </Toolbar>
      )}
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
      {viewMode === 'grid' ? (
        <FileGrid
          label="Files"
          rows={rows}
          location={mode === 'all' && providerFilter === null ? undefined : row => unifiedLocationOf(view, row)}
          updatingFor={row => updatingForRow(row, updating)}
          selection={selection}
          dispatch={dispatch}
          onOpen={commands.open}
          onMenu={(row, anchor) => setMenu({ row, anchor })}
          onStar={row => commands.star([row], !row.node.starred)}
          onDelete={() => commands.trash(chosen)}
          onRename={active => commands.rename(single ?? active)}
          onDrop={crawledPath === null ? upload : undefined}
          empty={empty}
        />
      ) : (
        <FileList
          label="Files"
          rows={rows}
          sort={sort}
          onSort={setSort}
          dateLabel="Modified"
          location={mode === 'all' && providerFilter === null ? undefined : row => unifiedLocationOf(view, row)}
          updatingFor={row => updatingForRow(row, updating)}
          selection={selection}
          dispatch={dispatch}
          onOpen={commands.open}
          onMenu={(row, anchor) => setMenu({ row, anchor })}
          onStar={row => commands.star([row], !row.node.starred)}
          onDelete={() => commands.trash(chosen)}
          onRename={active => commands.rename(single ?? active)}
          onDrop={crawledPath === null ? upload : undefined}
          empty={empty}
        />
      )}
      {menu ? <RowMenu row={menu.row} anchor={menu.anchor} commands={commands} onError={text => setNotice({ place, text })} onClose={() => setMenu(null)} /> : null}
      {open && 'rename' in open ? <RenameDialog node={open.rename} onClose={() => setOpen(null)} /> : null}
      {open && 'move' in open ? <MoveDialog ids={open.move} onClose={() => setOpen(null)} /> : null}
      {open && 'share' in open ? <ShareDialog id={open.share} onClose={() => setOpen(null)} /> : null}
      {open && 'link' in open ? <LinkDialog kind="folder" target={open.link} onClose={() => setOpen(null)} /> : null}
    </>
  )
}

export default FilesPage
