import { css } from '@emotion/react'
import { ConnectButton, PoweredByFkn } from '@fkn/lib/react'
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Copy,
  Download,
  Folder,
  FolderInput,
  Info,
  LayoutGrid,
  List as ListIcon,
  LockOpen,
  Menu,
  Monitor,
  Moon,
  MoreVertical,
  RotateCcw,
  Search,
  Share2,
  Star,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import type { DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation } from 'wouter'

import { AccountWidget } from '../components/account-widget'
import { ContextMenu } from '../components/context-menu'
import { DetailsPanel } from '../components/details-panel'
import {
  ConfirmDialog,
  MoveDialog,
  NamePromptDialog,
  OrphansDialog,
  ShareDialog,
} from '../components/dialogs'
import { FileIcon } from '../components/file-icon'
import { PreviewModal } from '../components/preview-modal'
import { Sidebar } from '../components/sidebar'
import { StorageView } from '../components/storage-view'
import { UploadTray } from '../components/upload-tray'
import { downloadDriveFile, downloadSelectionAsZip, isDownloadCancelled } from '../drive/download'
import { useDrive, useDriveSnapshot } from '../drive/hooks'
import { getFileReplicas, isFilePrimaryEncrypted } from '../drive/index-codec'
import {
  canMove,
  formatBytes,
  formatTimestamp,
  getBreadcrumbs,
  listVisibleEntries,
} from '../drive/tree'
import { FKN_BACKEND_ID, type DriveEntry, type DriveFileEntry, type DriveView, type LayoutMode, type SortDir, type SortKey } from '../drive/types'
import { extractDroppedFiles } from '../drive/upload-queue'
import type { ThemePreference } from '../theme'

const LAYOUT_KEY = 'drive:layout'

const savedLayout = (): LayoutMode => {
  if (typeof localStorage === 'undefined') return 'list'
  try {
    return localStorage.getItem(LAYOUT_KEY) === 'grid' ? 'grid' : 'list'
  } catch {
    return 'list'
  }
}

const shellStyle = css`
  height: 100%;
  display: flex;
  flex-direction: column;
`

const topBarStyle = css`
  height: 58px;
  flex: none;
  padding: 0 14px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  display: flex;
  align-items: center;
  gap: 12px;

  .menu-btn {
    display: none;
    width: 36px;
    height: 36px;
    border: none;
    border-radius: 8px;
    background: transparent;
    place-items: center;
    cursor: pointer;

    &:hover {
      background: var(--control);
    }

    @media (max-width: 820px) {
      display: grid;
    }
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: none;
    font-weight: 700;
    font-size: 1.0625rem;
  }

  .search-wrap {
    position: relative;
    flex: 1;
    max-width: 520px;
    margin-inline: auto;

    .search-ico {
      position: absolute;
      left: 11px;
      top: 50%;
      transform: translateY(-50%);
      color: var(--muted);
      pointer-events: none;
    }

    input {
      width: 100%;
      height: 38px;
      padding: 0 34px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--sunken);
      font-size: 0.875rem;

      &::placeholder {
        color: var(--muted);
      }
    }

    .clear-search {
      position: absolute;
      right: 6px;
      top: 50%;
      transform: translateY(-50%);
      width: 26px;
      height: 26px;
      display: grid;
      place-items: center;
      border: none;
      border-radius: 999px;
      background: transparent;
      color: var(--muted);
      cursor: pointer;

      &:hover {
        background: var(--control);
        color: var(--text);
      }
    }
  }

  .icon-btn {
    width: 36px;
    height: 36px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--control);
    cursor: pointer;

    &:hover {
      background: var(--control-hover);
      border-color: var(--border-strong);
    }
  }
`

const bodyStyle = css`
  flex: 1;
  min-height: 0;
  display: flex;
`

const mainStyle = css`
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;

  &[data-drop-active='true']::after {
    content: 'Drop files or folders to upload';
    position: absolute;
    inset: 10px;
    z-index: 35;
    border: 2px dashed var(--accent);
    border-radius: 12px;
    background: var(--accent-wash);
    display: grid;
    place-items: center;
    font-size: 1.0625rem;
    font-weight: 700;
    pointer-events: none;
  }
`

const toolbarStyle = css`
  min-height: 50px;
  flex: none;
  padding: 8px 16px;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;

  .crumbs {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-wrap: wrap;
    min-width: 0;

    a, .crumb-btn {
      padding: 4px 8px;
      border-radius: 6px;
      font-size: 0.9375rem;
      font-weight: 600;
      color: var(--muted);

      &:hover {
        background: var(--hover-wash);
        color: var(--text);
      }

      &[data-current='true'] {
        color: var(--text);
      }

      &[data-drop-target='true'] {
        background: var(--accent-wash);
        outline: 2px solid var(--accent);
      }
    }

    h1 {
      margin: 0;
      font-size: 1.0625rem;
      font-weight: 700;
    }
  }

  .tools {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .seg {
    display: inline-flex;
    padding: 3px;
    border-radius: 8px;
    background: var(--sunken);
    border: 1px solid var(--border);

    button {
      height: 28px;
      padding: 0 9px;
      border: none;
      border-radius: 5px;
      background: transparent;
      color: var(--muted);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 0.75rem;
      font-weight: 600;

      &[aria-pressed='true'] {
        background: var(--control-active);
        color: var(--text);
      }
    }
  }

  .btn {
    height: 32px;
    padding: 0 10px;
    border-radius: 7px;
    border: 1px solid var(--border);
    background: var(--control);
    font-size: 0.8125rem;
    font-weight: 600;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 5px;

    &:hover {
      background: var(--control-hover);
      border-color: var(--border-strong);
    }

    &[aria-pressed='true'] {
      background: var(--accent-wash);
      border-color: var(--accent);
    }

    &.danger {
      color: var(--danger);
    }
  }
`

const selBarStyle = css`
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  width: 100%;

  .count {
    font-size: 0.875rem;
    font-weight: 600;
    margin-inline-end: 6px;
  }
`

const scrollPaneStyle = css`
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 16px 80px;
`

const tableHeadStyle = css`
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr) 110px 110px 36px;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border);
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--muted);

  button {
    border: none;
    background: transparent;
    padding: 2px 0;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    cursor: pointer;
    text-align: left;

    &:hover {
      color: var(--text);
    }
  }

  @media (max-width: 640px) {
    grid-template-columns: 28px minmax(0, 1fr) 78px 32px;
    .col-mod { display: none; }
  }
`

const rowStyle = css`
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr) 110px 110px 36px;
  align-items: center;
  gap: 8px;
  min-height: 42px;
  padding: 4px 10px;
  border-radius: 8px;
  border-bottom: 1px solid var(--border);
  cursor: default;
  user-select: none;

  &:hover {
    background: var(--hover-wash);
  }

  &[aria-selected='true'] {
    background: var(--accent-wash);
  }

  &[data-drop-target='true'] {
    background: var(--accent-wash);
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .check-cell {
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .name-cell {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;

    .name-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 0.875rem;
      font-weight: 500;
    }

    .loc {
      font-size: 0.75rem;
      color: var(--muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .badges {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      color: var(--muted);
      flex: none;
    }

    .ext-tag {
      font-size: 0.6875rem;
      padding: 1px 6px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--sunken);
      color: var(--muted);
      white-space: nowrap;
    }
  }

  .num-cell {
    font-size: 0.8125rem;
    color: var(--muted);
    white-space: nowrap;
  }

  .more-btn {
    width: 30px;
    height: 30px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
    display: grid;
    place-items: center;
    cursor: pointer;

    &:hover {
      background: var(--control);
      color: var(--text);
    }
  }

  @media (max-width: 640px) {
    grid-template-columns: 28px minmax(0, 1fr) 78px 32px;
    .col-mod { display: none; }
  }
`

const gridStyle = css`
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(176px, 1fr));
  gap: 12px;
`

const cardStyle = css`
  position: relative;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  padding: 12px;
  display: grid;
  gap: 10px;
  cursor: default;
  user-select: none;

  &:hover {
    background: var(--elevated);
    border-color: var(--border-strong);
  }

  &[aria-selected='true'] {
    background: var(--accent-wash);
    border-color: var(--accent);
  }

  &[data-drop-target='true'] {
    background: var(--accent-wash);
    outline: 2px solid var(--accent);
  }

  .card-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .card-icon {
    height: 46px;
    display: grid;
    place-items: center;
    color: var(--muted);
  }

  .card-name {
    font-size: 0.875rem;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .card-meta {
    font-size: 0.75rem;
    color: var(--muted);
  }

  .more-btn {
    width: 28px;
    height: 28px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
    display: grid;
    place-items: center;
    cursor: pointer;

    &:hover {
      background: var(--control);
      color: var(--text);
    }
  }
`

const stateBoxStyle = css`
  max-width: 460px;
  margin: 64px auto 0;
  padding: 28px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  display: grid;
  justify-items: start;
  gap: 12px;

  h2 {
    margin: 0;
    font-size: 1.125rem;
  }

  p {
    margin: 0;
    color: var(--muted);
    font-size: 0.9375rem;
  }

  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin-top: 4px;
  }

  .btn {
    height: 36px;
    padding: 0 14px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--control);
    font-size: 0.875rem;
    font-weight: 600;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;

    &.primary {
      border-color: transparent;
      background: var(--accent);
      color: var(--accent-ink);
    }

    &.danger {
      border-color: transparent;
      background: var(--danger);
      color: #ffffff;
    }
  }
`

const errorBannerStyle = css`
  padding: 8px 16px;
  background: var(--danger-wash);
  border-bottom: 1px solid var(--border);
  color: var(--text);
  font-size: 0.8125rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;

  button {
    border: none;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }
`

type ActiveModal =
  | { kind: 'new-folder' }
  | { kind: 'rename', entry: DriveEntry }
  | { kind: 'move', ids: string[] }
  | { kind: 'share', file: DriveFileEntry }
  | { kind: 'delete-forever', ids: string[] }
  | { kind: 'empty-trash' }
  | { kind: 'orphans', scanning: boolean }
  | { kind: 'wipe-retired' }

export const DrivePage = ({
  view,
  folderId,
  themePref,
  onCycleTheme,
}: {
  view: DriveView
  folderId: string | null
  themePref: ThemePreference
  onCycleTheme: () => void
}) => {
  const { router, store, queue } = useDrive()
  const snap = useDriveSnapshot()
  const [, setLocation] = useLocation()

  const scopeKey = `${view}:${folderId ?? ''}`
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [sortState, setSortState] = useState<{ view: DriveView, by: SortKey, dir: SortDir }>({
    view,
    by: view === 'recent' ? 'modified' : 'name',
    dir: view === 'recent' ? 'desc' : 'asc',
  })
  const [layout, setLayout] = useState<LayoutMode>(savedLayout)
  const [showDetails, setShowDetails] = useState(false)
  const [prevScope, setPrevScope] = useState(scopeKey)
  const [selectedIdState, setSelectedIdState] = useState<string[]>([])
  const [anchorId, setAnchorId] = useState<string | null>(null)
  const [previewFile, setPreviewFile] = useState<DriveFileEntry | null>(null)
  const [modal, setModal] = useState<ActiveModal | null>(null)
  const [menu, setMenu] = useState<{ x: number, y: number, entries: DriveEntry[] } | null>(null)
  const [dropActive, setDropActive] = useState(false)
  const [dropFolderId, setDropFolderId] = useState<string | null | undefined>(undefined)
  const [actionError, setActionError] = useState<string | null>(null)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const folderInputRef = useRef<HTMLInputElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const draggingIdsRef = useRef<string[]>([])
  const dropDepthRef = useRef(0)

  const inScope = prevScope === scopeKey
  if (!inScope) {
    setPrevScope(scopeKey)
    setSelectedIdState([])
    setAnchorId(null)
    setMenu(null)
    setPreviewFile(null)
    setModal(null)
  }

  const run = useCallback((promise: Promise<unknown>) => {
    void promise.catch((err) => {
      setActionError(err instanceof Error ? err.message : 'Operation failed')
    })
  }, [])

  const sortBy = sortState.view === view ? sortState.by : (view === 'recent' ? 'modified' : 'name')
  const sortDir = sortState.view === view ? sortState.dir : (view === 'recent' ? 'desc' : 'asc')
  const activeMenu = inScope ? menu : null
  const activeAnchorId = inScope ? anchorId : null

  useEffect(() => {
    const input = folderInputRef.current as (HTMLInputElement & { webkitdirectory?: boolean }) | null
    if (input) input.webkitdirectory = true
  }, [])

  const selectedIds = useMemo(
    () => (inScope ? selectedIdState : []).filter((id) => Boolean(snap.index.entries[id])),
    [inScope, selectedIdState, snap.index.entries],
  )
  const setSelectedIds = useCallback((updater: string[] | ((prev: string[]) => string[])) => {
    setSelectedIdState((prev) => {
      const current = (inScope ? prev : []).filter((id) => Boolean(snap.index.entries[id]))
      return typeof updater === 'function' ? updater(current) : updater
    })
  }, [inScope, snap.index.entries])

  const isStorageView = view === 'storage'

  const breadcrumbs = useMemo(
    () => (view === 'my-drive' ? getBreadcrumbs(snap.index.entries, folderId) : []),
    [snap.index.entries, view, folderId],
  )

  const visibleItems = useMemo(
    () => (isStorageView ? [] : listVisibleEntries(snap.index, { view, folderId, query: searchQuery, sortBy, sortDir })),
    [isStorageView, snap.index, view, folderId, searchQuery, sortBy, sortDir],
  )

  const backendNames = useMemo(() => {
    const map = new Map<string, string>([[FKN_BACKEND_ID, 'FKN']])
    for (const b of snap.backendsConfig.backends) map.set(b.id, b.name)
    return map
  }, [snap.backendsConfig.backends])

  const previewableFiles = useMemo(
    () => visibleItems.map((i) => i.entry).filter((e): e is DriveFileEntry => e.kind === 'file'),
    [visibleItems],
  )

  const selectedEntries = useMemo(
    () => selectedIds.map((id) => snap.index.entries[id]).filter((e): e is DriveEntry => Boolean(e)),
    [selectedIds, snap.index.entries],
  )

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])

  const toggleLayout = (next: LayoutMode) => {
    setLayout(next)
    try { localStorage.setItem(LAYOUT_KEY, next) } catch {}
  }

  const toggleSort = (key: SortKey) => {
    setSortState((prev) => {
      const currentBy = prev.view === view ? prev.by : (view === 'recent' ? 'modified' : 'name')
      const currentDir = prev.view === view ? prev.dir : (view === 'recent' ? 'desc' : 'asc')
      return currentBy === key
        ? { view, by: key, dir: currentDir === 'asc' ? 'desc' : 'asc' }
        : { view, by: key, dir: key === 'name' ? 'asc' : 'desc' }
    })
  }

  const targetUploadFolder = view === 'my-drive' ? folderId : null

  const triggerDownload = (entriesToDownload: DriveEntry[]) => {
    if (entriesToDownload.length === 0) return
    setActionError(null)
    const openFile = (f: DriveFileEntry, opts?: { signal?: AbortSignal }) =>
      router.readFile(f, opts).then((res) => res.readable)
    if (entriesToDownload.length === 1 && entriesToDownload[0]?.kind === 'file') {
      const file = entriesToDownload[0]
      void downloadDriveFile(openFile, file).catch((err) => {
        if (!isDownloadCancelled(err)) setActionError(err instanceof Error ? err.message : 'Download failed')
      })
      return
    }
    const baseName = entriesToDownload.length === 1
      ? `${entriesToDownload[0]?.name ?? 'drive'}.zip`
      : 'drive-files.zip'
    void downloadSelectionAsZip(
      openFile,
      snap.index.entries,
      entriesToDownload.map((e) => e.id),
      baseName,
    ).catch((err) => {
      if (!isDownloadCancelled(err)) setActionError(err instanceof Error ? err.message : 'Download failed')
    })
  }

  const openEntry = useCallback((entry: DriveEntry) => {
    if (view === 'trash') return
    if (entry.kind === 'folder') {
      setLocation(`/f/${entry.id}`)
      return
    }
    setPreviewFile(entry)
  }, [view, setLocation])

  const selectRow = (entry: DriveEntry, event: ReactMouseEvent) => {
    const visibleIds = visibleItems.map((i) => i.entry.id)
    if (event.shiftKey && activeAnchorId) {
      const a = visibleIds.indexOf(activeAnchorId)
      const b = visibleIds.indexOf(entry.id)
      if (a !== -1 && b !== -1) {
        const [start, end] = a < b ? [a, b] : [b, a]
        setSelectedIds(visibleIds.slice(start, end + 1))
        return
      }
    }
    if (event.metaKey || event.ctrlKey) {
      setSelectedIds((prev) =>
        prev.includes(entry.id) ? prev.filter((x) => x !== entry.id) : [...prev, entry.id],
      )
      setAnchorId(entry.id)
      return
    }
    setSelectedIds([entry.id])
    setAnchorId(entry.id)
  }

  const toggleCheck = (entry: DriveEntry, event: ReactMouseEvent) => {
    event.stopPropagation()
    setSelectedIds((prev) =>
      prev.includes(entry.id) ? prev.filter((x) => x !== entry.id) : [...prev, entry.id],
    )
    setAnchorId(entry.id)
  }

  const openOrphansModal = () => {
    setModal({ kind: 'orphans', scanning: true })
    void store.scanOrphans()
      .catch((err) => setActionError(err instanceof Error ? err.message : 'Scan failed'))
      .finally(() => setModal((cur) => (cur?.kind === 'orphans' ? { kind: 'orphans', scanning: false } : cur)))
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const editing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      if (modal || previewFile || activeMenu) return

      if (event.key === '/' && !editing) {
        event.preventDefault()
        searchInputRef.current?.focus()
        return
      }
      if (editing) return

      if (event.key === 'Escape') {
        setSelectedIds([])
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
        event.preventDefault()
        setSelectedIds(visibleItems.map((i) => i.entry.id))
        return
      }
      if (event.key === 'F2' && selectedEntries.length === 1 && selectedEntries[0] && view !== 'trash') {
        event.preventDefault()
        setModal({ kind: 'rename', entry: selectedEntries[0] })
        return
      }
      if (event.key === 'Enter' && selectedEntries.length === 1 && selectedEntries[0] && view !== 'trash') {
        event.preventDefault()
        openEntry(selectedEntries[0])
        return
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && selectedEntries.length > 0) {
        event.preventDefault()
        if (view === 'trash') {
          setModal({ kind: 'delete-forever', ids: selectedEntries.map((e) => e.id) })
        } else {
          run(store.trashEntries(selectedEntries.map((e) => e.id)))
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [modal, previewFile, activeMenu, visibleItems, selectedEntries, view, store, openEntry, setSelectedIds, run])

  const handleDragEnterExternal = (event: ReactDragEvent) => {
    if (!event.dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    dropDepthRef.current++
    if (snap.status === 'ready') setDropActive(true)
  }

  const handleDragLeaveExternal = (event: ReactDragEvent) => {
    if (!event.dataTransfer?.types.includes('Files')) return
    dropDepthRef.current = Math.max(0, dropDepthRef.current - 1)
    if (dropDepthRef.current === 0) setDropActive(false)
  }

  const handleDropExternal = async (event: ReactDragEvent) => {
    if (!event.dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    dropDepthRef.current = 0
    setDropActive(false)
    if (snap.status !== 'ready') return
    try {
      const items = await extractDroppedFiles(event.dataTransfer)
      if (items.length > 0) await queue.enqueueRelativeFiles(items, targetUploadFolder)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Upload failed')
    }
  }

  const startInternalDrag = (entry: DriveEntry, event: ReactDragEvent) => {
    if (view === 'trash') return
    const ids = selectedSet.has(entry.id) ? selectedIds : [entry.id]
    draggingIdsRef.current = ids
    event.dataTransfer?.setData('application/x-drive-ids', JSON.stringify(ids))
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
  }

  const allowFolderDrop = (targetId: string | null, event: ReactDragEvent) => {
    if (draggingIdsRef.current.length === 0) return
    if (!canMove(snap.index.entries, draggingIdsRef.current, targetId)) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    setDropFolderId(targetId)
  }

  const dropOnFolder = (targetId: string | null, event: ReactDragEvent) => {
    const ids = draggingIdsRef.current
    draggingIdsRef.current = []
    setDropFolderId(undefined)
    if (ids.length === 0 || !canMove(snap.index.entries, ids, targetId)) return
    event.preventDefault()
    run(store.moveEntries(ids, targetId))
  }

  const renderHeaderTitle = () => {
    if (searchQuery.trim()) return <h1>Search: {searchQuery.trim()}</h1>
    if (view === 'recent') return <h1>Recent</h1>
    if (view === 'starred') return <h1>Starred</h1>
    if (view === 'trash') return <h1>Trash</h1>
    return (
      <>
        <Link
          href="/"
          data-current={folderId === null ? 'true' : undefined}
          data-drop-target={dropFolderId === null ? 'true' : undefined}
          onDragOver={(e) => allowFolderDrop(null, e)}
          onDragLeave={() => setDropFolderId(undefined)}
          onDrop={(e) => dropOnFolder(null, e)}
        >
          My Drive
        </Link>
        {breadcrumbs.map((crumb, idx) => (
          <span key={crumb.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <ChevronRight size={15} color="var(--muted)" />
            <Link
              href={`/f/${crumb.id}`}
              data-current={idx === breadcrumbs.length - 1 ? 'true' : undefined}
              data-drop-target={dropFolderId === crumb.id ? 'true' : undefined}
              onDragOver={(e) => allowFolderDrop(crumb.id, e)}
              onDragLeave={() => setDropFolderId(undefined)}
              onDrop={(e) => dropOnFolder(crumb.id, e)}
            >
              {crumb.name}
            </Link>
          </span>
        ))}
      </>
    )
  }

  const singleSelected = selectedEntries.length === 1 ? selectedEntries[0] : null
  const allSelectedStarred = selectedEntries.length > 0 && selectedEntries.every((e) => e.starred === true)
  const inspectedEntry = singleSelected ?? null

  return (
    <div css={shellStyle}>
      <header css={topBarStyle}>
        <button className="menu-btn" type="button" aria-label="Toggle navigation" onClick={() => setMobileNavOpen((v) => !v)}>
          <Menu size={20} />
        </button>

        <div className="brand">
          <Link href="/" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Folder size={20} />
            <span>Drive</span>
          </Link>
          <PoweredByFkn />
        </div>

        <div className="search-wrap">
          <Search size={16} className="search-ico" />
          <input
            ref={searchInputRef}
            type="search"
            placeholder="Search in Drive"
            aria-label="Search in Drive"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.currentTarget.value)}
          />
          {searchQuery && (
            <button className="clear-search" type="button" aria-label="Clear search" onClick={() => setSearchQuery('')}>
              <X size={14} />
            </button>
          )}
        </div>

        <button
          className="icon-btn"
          type="button"
          aria-label={`Theme: ${themePref}`}
          title={`Theme: ${themePref}`}
          onClick={onCycleTheme}
        >
          {themePref === 'dark' ? <Moon size={16} /> : themePref === 'light' ? <Sun size={16} /> : <Monitor size={16} />}
        </button>

        <AccountWidget />
      </header>

      <div css={bodyStyle}>
        <Sidebar
          view={view}
          mobileOpen={mobileNavOpen}
          onCloseMobile={() => setMobileNavOpen(false)}
          onNewFolder={() => setModal({ kind: 'new-folder' })}
          onPickFiles={() => fileInputRef.current?.click()}
          onPickFolder={() => folderInputRef.current?.click()}
          onOpenOrphans={openOrphansModal}
        />

        <main
          css={mainStyle}
          data-drop-active={dropActive ? 'true' : undefined}
          onDragEnter={handleDragEnterExternal}
          onDragOver={(e) => {
            if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
          }}
          onDragLeave={handleDragLeaveExternal}
          onDrop={(e) => void handleDropExternal(e)}
        >
          {actionError && (
            <div css={errorBannerStyle} role="alert">
              <span>{actionError}</span>
              <button type="button" aria-label="Dismiss error" onClick={() => setActionError(null)}>
                <X size={15} />
              </button>
            </div>
          )}

          {snap.status === 'ready' && !isStorageView && (
            <div css={toolbarStyle}>
              {selectedEntries.length > 0 ? (
                <div css={selBarStyle}>
                  <span className="count">{selectedEntries.length} selected</span>
                  <button className="btn" type="button" onClick={() => setSelectedIds([])}>Clear</button>
                  {view === 'trash' ? (
                    <>
                      <button className="btn" type="button" onClick={() => run(store.restoreEntries(selectedIds))}>
                        <RotateCcw size={14} />
                        Restore
                      </button>
                      <button className="btn danger" type="button" onClick={() => setModal({ kind: 'delete-forever', ids: selectedIds })}>
                        <Trash2 size={14} />
                        Delete forever
                      </button>
                    </>
                  ) : (
                    <>
                      <button className="btn" type="button" onClick={() => triggerDownload(selectedEntries)}>
                        <Download size={14} />
                        {singleSelected?.kind === 'file' ? 'Download' : 'Download ZIP'}
                      </button>
                      {singleSelected?.kind === 'file' && (
                        <button className="btn" type="button" onClick={() => setModal({ kind: 'share', file: singleSelected })}>
                          <Share2 size={14} />
                          Share
                        </button>
                      )}
                      <button className="btn" type="button" onClick={() => setModal({ kind: 'move', ids: selectedIds })}>
                        <FolderInput size={14} />
                        Move
                      </button>
                      <button className="btn" type="button" onClick={() => run(store.setStarred(selectedIds, !allSelectedStarred))}>
                        <Star size={14} />
                        {allSelectedStarred ? 'Unstar' : 'Star'}
                      </button>
                      <button className="btn danger" type="button" onClick={() => run(store.trashEntries(selectedIds))}>
                        <Trash2 size={14} />
                        Trash
                      </button>
                    </>
                  )}
                </div>
              ) : (
                <>
                  <div className="crumbs">{renderHeaderTitle()}</div>
                  <div className="tools">
                    {view === 'trash' && visibleItems.length > 0 && (
                      <button className="btn danger" type="button" onClick={() => setModal({ kind: 'empty-trash' })}>
                        Empty trash
                      </button>
                    )}
                    <div className="seg" role="group" aria-label="View layout">
                      <button type="button" aria-pressed={layout === 'list'} aria-label="List view" onClick={() => toggleLayout('list')}>
                        <ListIcon size={15} />
                      </button>
                      <button type="button" aria-pressed={layout === 'grid'} aria-label="Grid view" onClick={() => toggleLayout('grid')}>
                        <LayoutGrid size={15} />
                      </button>
                    </div>
                    <button
                      className="btn"
                      type="button"
                      aria-pressed={showDetails}
                      aria-label="Toggle details"
                      onClick={() => setShowDetails((v) => !v)}
                    >
                      <Info size={15} />
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          <div css={scrollPaneStyle} onClick={(e) => { if (e.target === e.currentTarget) setSelectedIds([]) }}>
            {snap.status === 'loading' && (
              <div css={stateBoxStyle}>
                <h2>Loading Drive...</h2>
              </div>
            )}

            {snap.status === 'signed-out' && (
              <div css={stateBoxStyle}>
                <h2>Sign in to open Drive</h2>
                {import.meta.env.VITE_DRIVE_MOCK === '1' ? (
                  <button className="btn primary" type="button" onClick={() => run(store.login())}>
                    Connect FKN
                  </button>
                ) : (
                  <ConnectButton style={{ width: 150, height: 40 }} />
                )}
              </div>
            )}

            {snap.status === 'locked' && (
              <div css={stateBoxStyle}>
                <h2>Storage is locked</h2>
                <p>Unlock your FKN encryption key to access your files.</p>
                <div className="row">
                  <button className="btn primary" type="button" onClick={() => run(store.refresh())}>
                    Unlock
                  </button>
                </div>
              </div>
            )}

            {snap.status === 'retired' && (
              <div css={stateBoxStyle}>
                <h2>Files need a previous key</h2>
                <p>Restore a backup on fkn.app or delete unreadable files.</p>
                <div className="row">
                  <a className="btn primary" href="https://fkn.app/account/usage" target="_blank" rel="noreferrer">
                    Restore backup on fkn.app
                  </a>
                  <button className="btn danger" type="button" onClick={() => setModal({ kind: 'wipe-retired' })}>
                    Delete unreadable files
                  </button>
                </div>
              </div>
            )}

            {(snap.status === 'corrupt' || snap.status === 'unreachable') && (
              <div css={stateBoxStyle}>
                <h2>{snap.status === 'corrupt' ? 'Index format error' : 'Storage unreachable'}</h2>
                <p>{snap.errorMessage ?? 'Unable to load Drive index.'}</p>
                <div className="row">
                  <button className="btn primary" type="button" onClick={() => run(store.refresh())}>
                    Retry
                  </button>
                </div>
              </div>
            )}

            {snap.status === 'ready' && isStorageView && <StorageView />}

            {snap.status === 'ready' && !isStorageView && visibleItems.length === 0 && (
              <div css={stateBoxStyle}>
                <h2>{searchQuery.trim() ? 'No matching items' : view === 'trash' ? 'Trash is empty' : 'Nothing here yet'}</h2>
                {view === 'my-drive' && !searchQuery.trim() && (
                  <div className="row">
                    <button className="btn primary" type="button" onClick={() => fileInputRef.current?.click()}>
                      Upload files
                    </button>
                    <button className="btn" type="button" onClick={() => setModal({ kind: 'new-folder' })}>
                      New folder
                    </button>
                  </div>
                )}
              </div>
            )}

            {snap.status === 'ready' && !isStorageView && visibleItems.length > 0 && layout === 'list' && (
              <>
                <div css={tableHeadStyle}>
                  <span />
                  <button type="button" onClick={() => toggleSort('name')}>
                    Name
                    {sortBy === 'name' && (sortDir === 'asc' ? <ArrowUp size={13} /> : <ArrowDown size={13} />)}
                  </button>
                  <button className="col-mod" type="button" onClick={() => toggleSort('modified')}>
                    {view === 'trash' ? 'Trashed' : 'Modified'}
                    {sortBy === 'modified' && (sortDir === 'asc' ? <ArrowUp size={13} /> : <ArrowDown size={13} />)}
                  </button>
                  <button type="button" onClick={() => toggleSort('size')}>
                    Size
                    {sortBy === 'size' && (sortDir === 'asc' ? <ArrowUp size={13} /> : <ArrowDown size={13} />)}
                  </button>
                  <span />
                </div>

                <div role="listbox" aria-label="Files and folders" aria-multiselectable="true">
                  {visibleItems.map(({ entry, locationLabel }) => {
                    const selected = selectedSet.has(entry.id)
                    const isFolder = entry.kind === 'folder'
                    return (
                      <div
                        key={entry.id}
                        css={rowStyle}
                        role="option"
                        tabIndex={0}
                        aria-selected={selected}
                        data-entry-id={entry.id}
                        data-drop-target={isFolder && dropFolderId === entry.id ? 'true' : undefined}
                        draggable={view !== 'trash'}
                        onDragStart={(e) => startInternalDrag(entry, e)}
                        onDragEnd={() => { draggingIdsRef.current = []; setDropFolderId(undefined) }}
                        onDragOver={isFolder ? (e) => allowFolderDrop(entry.id, e) : undefined}
                        onDragLeave={isFolder ? () => setDropFolderId(undefined) : undefined}
                        onDrop={isFolder ? (e) => dropOnFolder(entry.id, e) : undefined}
                        onClick={(e) => selectRow(entry, e)}
                        onDoubleClick={() => openEntry(entry)}
                        onContextMenu={(e) => {
                          e.preventDefault()
                          const active = selectedSet.has(entry.id) ? selectedEntries : [entry]
                          if (!selectedSet.has(entry.id)) setSelectedIds([entry.id])
                          setMenu({ x: e.clientX, y: e.clientY, entries: active })
                        }}
                      >
                        <div className="check-cell">
                          <input
                            type="checkbox"
                            checked={selected}
                            aria-label={`Select ${entry.name}`}
                            onClick={(e) => toggleCheck(entry, e)}
                            onChange={() => {}}
                          />
                        </div>
                        <div className="name-cell">
                          <FileIcon entry={entry} size={18} />
                          <div style={{ minWidth: 0 }}>
                            <div className="name-text">{entry.name}</div>
                            {locationLabel && <div className="loc">{locationLabel}</div>}
                          </div>
                          <span className="badges">
                            {entry.starred && <Star size={13} fill="currentColor" aria-label="Starred" />}
                            {entry.kind === 'file' && entry.shared && <Share2 size={13} aria-label="Shared" />}
                            {entry.kind === 'file' && !isFilePrimaryEncrypted(entry) && (
                              <LockOpen size={13} color="var(--warn)" aria-label="Unencrypted" />
                            )}
                            {entry.kind === 'file' && (() => {
                              const reps = getFileReplicas(entry)
                              const primaryId = reps[0]?.backendId ?? FKN_BACKEND_ID
                              const mirrorCount = reps.slice(1).filter((r) => r.status === 'ready').length
                              return (
                                <>
                                  {primaryId !== FKN_BACKEND_ID && (
                                    <span className="ext-tag">{backendNames.get(primaryId) ?? 'External'}</span>
                                  )}
                                  {mirrorCount > 0 && (
                                    <span className="ext-tag" title={`${mirrorCount + 1} copies`}>
                                      <Copy size={10} style={{ marginRight: 3, verticalAlign: 'middle' }} />
                                      +{mirrorCount}
                                    </span>
                                  )}
                                </>
                              )
                            })()}
                          </span>
                        </div>
                        <div className="num-cell col-mod">
                          {formatTimestamp(view === 'trash' ? (entry.trashedAt ?? entry.updatedAt) : entry.updatedAt)}
                        </div>
                        <div className="num-cell">
                          {entry.kind === 'file' ? formatBytes(entry.size) : '--'}
                        </div>
                        <button
                          className="more-btn"
                          type="button"
                          aria-label={`Actions for ${entry.name}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
                            setSelectedIds([entry.id])
                            setMenu({ x: rect.right, y: rect.bottom + 4, entries: [entry] })
                          }}
                        >
                          <MoreVertical size={16} />
                        </button>
                      </div>
                    )
                  })}
                </div>
              </>
            )}

            {snap.status === 'ready' && !isStorageView && visibleItems.length > 0 && layout === 'grid' && (
              <div css={gridStyle} role="listbox" aria-label="Files and folders" aria-multiselectable="true">
                {visibleItems.map(({ entry }) => {
                  const selected = selectedSet.has(entry.id)
                  const isFolder = entry.kind === 'folder'
                  return (
                    <div
                      key={entry.id}
                      css={cardStyle}
                      role="option"
                      tabIndex={0}
                      aria-selected={selected}
                      data-entry-id={entry.id}
                      data-drop-target={isFolder && dropFolderId === entry.id ? 'true' : undefined}
                      draggable={view !== 'trash'}
                      onDragStart={(e) => startInternalDrag(entry, e)}
                      onDragEnd={() => { draggingIdsRef.current = []; setDropFolderId(undefined) }}
                      onDragOver={isFolder ? (e) => allowFolderDrop(entry.id, e) : undefined}
                      onDragLeave={isFolder ? () => setDropFolderId(undefined) : undefined}
                      onDrop={isFolder ? (e) => dropOnFolder(entry.id, e) : undefined}
                      onClick={(e) => selectRow(entry, e)}
                      onDoubleClick={() => openEntry(entry)}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        const active = selectedSet.has(entry.id) ? selectedEntries : [entry]
                        if (!selectedSet.has(entry.id)) setSelectedIds([entry.id])
                        setMenu({ x: e.clientX, y: e.clientY, entries: active })
                      }}
                    >
                      <div className="card-top">
                        <input
                          type="checkbox"
                          checked={selected}
                          aria-label={`Select ${entry.name}`}
                          onClick={(e) => toggleCheck(entry, e)}
                          onChange={() => {}}
                        />
                        <button
                          className="more-btn"
                          type="button"
                          aria-label={`Actions for ${entry.name}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
                            setSelectedIds([entry.id])
                            setMenu({ x: rect.right, y: rect.bottom + 4, entries: [entry] })
                          }}
                        >
                          <MoreVertical size={16} />
                        </button>
                      </div>
                      <div className="card-icon">
                        <FileIcon entry={entry} size={34} />
                      </div>
                      <div className="card-name" title={entry.name}>{entry.name}</div>
                      <div className="card-meta" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span>{entry.kind === 'file' ? formatBytes(entry.size) : 'Folder'}</span>
                        {entry.kind === 'file' && !isFilePrimaryEncrypted(entry) && (
                          <LockOpen size={12} color="var(--warn)" aria-label="Unencrypted" />
                        )}
                        {entry.kind === 'file' && (() => {
                          const primaryId = getFileReplicas(entry)[0]?.backendId ?? FKN_BACKEND_ID
                          return primaryId !== FKN_BACKEND_ID ? (
                            <span>· {backendNames.get(primaryId) ?? 'External'}</span>
                          ) : null
                        })()}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </main>

        {showDetails && snap.status === 'ready' && !isStorageView && (
          <DetailsPanel
            entry={inspectedEntry}
            entries={snap.index.entries}
            backendsConfig={snap.backendsConfig}
            onClose={() => setShowDetails(false)}
            onDownload={(entry) => triggerDownload([entry])}
            onShare={(file) => setModal({ kind: 'share', file })}
          />
        )}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        data-testid="upload-files-input"
        onChange={(e) => {
          const files = Array.from((e.target as HTMLInputElement).files ?? [])
          ;(e.target as HTMLInputElement).value = ''
          if (files.length > 0) queue.enqueueFiles(files, targetUploadFolder)
        }}
      />

      <input
        ref={folderInputRef}
        type="file"
        multiple
        hidden
        data-testid="upload-folder-input"
        onChange={(e) => {
          const files = Array.from((e.target as HTMLInputElement).files ?? [])
          ;(e.target as HTMLInputElement).value = ''
          if (files.length > 0) {
            run(queue.enqueueRelativeFiles(
              files.map((file) => ({ file, relativePath: file.webkitRelativePath || file.name })),
              targetUploadFolder,
            ))
          }
        }}
      />

      <UploadTray />

      {activeMenu && (
        <ContextMenu
          x={activeMenu.x}
          y={activeMenu.y}
          entries={activeMenu.entries}
          inTrash={view === 'trash'}
          onClose={() => setMenu(null)}
          onOpen={openEntry}
          onDownload={triggerDownload}
          onShare={(file) => { if (file.kind === 'file') setModal({ kind: 'share', file }) }}
          onRename={(entry) => setModal({ kind: 'rename', entry })}
          onMove={(entries) => setModal({ kind: 'move', ids: entries.map((e) => e.id) })}
          onToggleStar={(entries, starred) => run(store.setStarred(entries.map((e) => e.id), starred))}
          onTrash={(entries) => run(store.trashEntries(entries.map((e) => e.id)))}
          onRestore={(entries) => run(store.restoreEntries(entries.map((e) => e.id)))}
          onDeleteForever={(entries) => setModal({ kind: 'delete-forever', ids: entries.map((e) => e.id) })}
        />
      )}

      {previewFile && (
        <PreviewModal
          file={previewFile}
          files={previewableFiles}
          onSelect={setPreviewFile}
          onClose={() => setPreviewFile(null)}
          onShare={view === 'trash' ? undefined : (f) => setModal({ kind: 'share', file: f })}
        />
      )}

      {modal?.kind === 'new-folder' && (
        <NamePromptDialog
          title="New folder"
          initialValue="Untitled folder"
          submitLabel="Create"
          onClose={() => setModal(null)}
          onSubmit={async (name) => { await store.createFolder(targetUploadFolder, name) }}
        />
      )}

      {modal?.kind === 'rename' && (
        <NamePromptDialog
          title="Rename"
          initialValue={modal.entry.name}
          submitLabel="Save"
          selectStem={modal.entry.kind === 'file'}
          onClose={() => setModal(null)}
          onSubmit={async (name) => { await store.renameEntry(modal.entry.id, name) }}
        />
      )}

      {modal?.kind === 'move' && (
        <MoveDialog
          entries={snap.index.entries}
          itemIds={modal.ids}
          initialFolderId={targetUploadFolder}
          onClose={() => setModal(null)}
          onMove={async (target) => { await store.moveEntries(modal.ids, target) }}
        />
      )}

      {modal?.kind === 'share' && (
        <ShareDialog
          file={modal.file}
          onClose={() => setModal(null)}
          onEnsureShared={store.markShared}
          onCopyToFknAndShare={store.copyFileToFknAndShare}
          onStopSharing={store.stopSharing}
        />
      )}

      {modal?.kind === 'delete-forever' && (
        <ConfirmDialog
          title="Delete forever?"
          message={`Permanently delete ${modal.ids.length} ${modal.ids.length === 1 ? 'item' : 'items'} and revoke any share links?`}
          confirmLabel="Delete forever"
          danger
          onClose={() => setModal(null)}
          onConfirm={() => store.deleteForever(modal.ids)}
        />
      )}

      {modal?.kind === 'empty-trash' && (
        <ConfirmDialog
          title="Empty trash?"
          message="Permanently delete all items in Trash?"
          confirmLabel="Empty trash"
          danger
          onClose={() => setModal(null)}
          onConfirm={() => store.emptyTrash()}
        />
      )}

      {modal?.kind === 'wipe-retired' && (
        <ConfirmDialog
          title="Delete unreadable files?"
          message="Remove all stored Drive objects that cannot be opened after your key reset?"
          confirmLabel="Delete all"
          danger
          onClose={() => setModal(null)}
          onConfirm={() => store.wipeRetiredStorage()}
        />
      )}

      {modal?.kind === 'orphans' && (
        <OrphansDialog
          orphans={snap.orphans}
          scanning={modal.scanning}
          onClose={() => setModal(null)}
          onDeleteAll={(urls: string[]) => store.deleteOrphans(urls)}
        />
      )}
    </div>
  )
}
