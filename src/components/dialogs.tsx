import { css } from '@emotion/react'
import { Check, Copy, Folder, Link2Off, X } from 'lucide-react'
import type { FormEvent, ReactNode } from 'react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { getFknReplica } from '../drive/index-codec'
import { buildShareUrl } from '../drive/share-codec'
import { canMove, formatBytes, formatTimestamp } from '../drive/tree'
import type { DriveEntry, DriveFileEntry, DriveFolderEntry, StoredObjectInfo } from '../drive/types'
import { pushLayer, trapFocusInContainer } from './layer-stack'

const overlayStyle = css`
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(0, 0, 0, 0.56);
`

const dialogStyle = css`
  width: 100%;
  max-width: 440px;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--elevated);
  box-shadow: var(--shadow);
  padding: 20px;
  display: grid;
  gap: 14px;

  .dialog-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;

    h2 {
      margin: 0;
      font-size: 1.0625rem;
      font-weight: 700;
    }

    .close-btn {
      width: 30px;
      height: 30px;
      display: grid;
      place-items: center;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: var(--muted);
      cursor: pointer;

      &:hover {
        background: var(--control);
        color: var(--text);
      }
    }
  }

  .field {
    width: 100%;
    height: 38px;
    padding: 0 12px;
    border-radius: 8px;
    border: 1px solid var(--border-ctrl);
    background: var(--sunken);
    color: var(--text);
    font-size: 0.9375rem;
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 4px;
  }

  .btn {
    height: 36px;
    padding: 0 14px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--control);
    color: var(--text);
    font-size: 0.875rem;
    font-weight: 600;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;

    &:hover:not(:disabled) {
      background: var(--control-hover);
      border-color: var(--border-strong);
    }

    &:disabled {
      opacity: 0.55;
      cursor: default;
    }

    &.primary {
      border-color: transparent;
      background: var(--accent);
      color: var(--accent-ink);

      &:hover:not(:disabled) {
        background: var(--accent-hover);
      }
    }

    &.danger {
      border-color: transparent;
      background: var(--danger);
      color: #ffffff;
    }
  }

  .error-line {
    color: var(--danger);
    font-size: 0.8125rem;
  }
`

const folderListStyle = css`
  max-height: 240px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--sunken);
  padding: 4px;
  display: grid;
  gap: 2px;

  button {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 7px 10px;
    border: none;
    border-radius: 6px;
    background: transparent;
    text-align: left;
    font-size: 0.875rem;
    cursor: pointer;

    &:hover:not(:disabled) {
      background: var(--hover-wash);
    }

    &[data-selected='true'] {
      background: var(--accent-wash);
      font-weight: 600;
    }

    &:disabled {
      opacity: 0.4;
      cursor: default;
    }
  }
`

const shareUrlBoxStyle = css`
  display: flex;
  gap: 8px;

  input {
    flex: 1;
    min-width: 0;
  }
`

const orphanListStyle = css`
  max-height: 220px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--sunken);
  padding: 6px;
  display: grid;
  gap: 4px;
  font-size: 0.8125rem;

  .row {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    padding: 5px 8px;
    border-radius: 6px;
    background: var(--surface);
  }

  .id {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: ui-monospace, monospace;
  }

  .meta {
    flex: none;
    color: var(--muted);
  }
`

export const Modal = ({
  title,
  onClose,
  children,
}: {
  title: string
  onClose: () => void
  children: ReactNode
}) => {
  const dialogRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  useLayoutEffect(() => { onCloseRef.current = onClose }, [onClose])

  useLayoutEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null
    const layer = pushLayer(() => onCloseRef.current())
    const el = dialogRef.current
    if (el && !el.contains(document.activeElement)) {
      el.focus({ preventScroll: true })
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Tab' && layer.isTop()) {
        trapFocusInContainer(dialogRef.current, event)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      layer.remove()
      if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === 'function') {
        previousFocus.focus()
      }
    }
  }, [])

  return (
    <div css={overlayStyle} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={dialogRef} tabIndex={-1} css={dialogStyle} role="dialog" aria-modal="true" aria-label={title}>
        <div className="dialog-head">
          <h2>{title}</h2>
          <button className="close-btn" type="button" aria-label="Close" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}

export const NamePromptDialog = ({
  title,
  initialValue,
  submitLabel,
  selectStem,
  onClose,
  onSubmit,
}: {
  title: string
  initialValue: string
  submitLabel: string
  selectStem?: boolean
  onClose: () => void
  onSubmit: (value: string) => Promise<void>
}) => {
  const [value, setValue] = useState(initialValue)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.focus()
    if (selectStem) {
      const dot = initialValue.lastIndexOf('.')
      input.setSelectionRange(0, dot > 0 ? dot : initialValue.length)
    } else {
      input.select()
    }
  }, [initialValue, selectStem])

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const trimmed = value.trim()
    if (!trimmed) return
    setBusy(true)
    setError(null)
    try {
      await onSubmit(trimmed)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed')
      setBusy(false)
    }
  }

  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={(e) => void handleSubmit(e)}>
        <input
          ref={inputRef}
          className="field"
          type="text"
          value={value}
          onChange={(e) => setValue(e.currentTarget.value)}
          disabled={busy}
        />
        {error && <div className="error-line">{error}</div>}
        <div className="actions">
          <button className="btn" type="button" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn primary" type="submit" disabled={busy || !value.trim()}>{submitLabel}</button>
        </div>
      </form>
    </Modal>
  )
}

type FolderNode = { folder: DriveFolderEntry | null, depth: number }

const buildFolderTree = (entries: Record<string, DriveEntry>): FolderNode[] => {
  const children = new Map<string | null, DriveFolderEntry[]>()
  for (const entry of Object.values(entries)) {
    if (entry.kind !== 'folder' || entry.trashedAt !== undefined) continue
    const list = children.get(entry.parentId) ?? []
    list.push(entry)
    children.set(entry.parentId, list)
  }
  for (const list of children.values()) list.sort((a, b) => a.name.localeCompare(b.name))

  const result: FolderNode[] = [{ folder: null, depth: 0 }]
  const seen = new Set<string>()
  const walk = (parentId: string | null, depth: number) => {
    for (const folder of children.get(parentId) ?? []) {
      if (seen.has(folder.id)) continue
      seen.add(folder.id)
      result.push({ folder, depth })
      walk(folder.id, depth + 1)
    }
  }
  walk(null, 1)
  return result
}

export const MoveDialog = ({
  entries,
  itemIds,
  initialFolderId,
  onClose,
  onMove,
}: {
  entries: Record<string, DriveEntry>
  itemIds: string[]
  initialFolderId: string | null
  onClose: () => void
  onMove: (targetFolderId: string | null) => Promise<void>
}) => {
  const [target, setTarget] = useState<string | null>(initialFolderId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nodes = useMemo(() => buildFolderTree(entries), [entries])
  const valid = canMove(entries, itemIds, target)

  const handleConfirm = async () => {
    if (!valid) return
    setBusy(true)
    setError(null)
    try {
      await onMove(target)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Move failed')
      setBusy(false)
    }
  }

  return (
    <Modal title={`Move ${itemIds.length === 1 ? 'item' : `${itemIds.length} items`}`} onClose={onClose}>
      <div css={folderListStyle} role="listbox" aria-label="Destination folder">
        {nodes.map(({ folder, depth }) => {
          const id = folder?.id ?? null
          const allowed = canMove(entries, itemIds, id)
          return (
            <button
              key={id ?? 'root'}
              type="button"
              disabled={!allowed || busy}
              data-selected={target === id ? 'true' : undefined}
              style={{ paddingLeft: `${10 + depth * 18}px` }}
              onClick={() => setTarget(id)}
            >
              <Folder size={15} />
              <span>{folder?.name ?? 'My Drive'}</span>
            </button>
          )
        })}
      </div>
      {error && <div className="error-line">{error}</div>}
      <div className="actions">
        <button className="btn" type="button" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="btn primary" type="button" disabled={!valid || busy} onClick={() => void handleConfirm()}>
          {busy ? 'Moving...' : 'Move here'}
        </button>
      </div>
    </Modal>
  )
}

export const ShareDialog = ({
  file,
  onClose,
  onEnsureShared,
  onCopyToFknAndShare,
  onStopSharing,
}: {
  file: DriveFileEntry
  onClose: () => void
  onEnsureShared: (id: string) => Promise<DriveFileEntry | null>
  onCopyToFknAndShare?: (id: string) => Promise<DriveFileEntry | null>
  onStopSharing: (id: string) => Promise<DriveFileEntry | null>
}) => {
  const [current, setCurrent] = useState(file)
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const fknReplica = useMemo(() => getFknReplica(current), [current])

  const shareUrl = useMemo(() => {
    if (!fknReplica?.key) return ''
    try {
      return buildShareUrl(window.location.origin, fknReplica.locator, fknReplica.key, current.name)
    } catch {
      return ''
    }
  }, [fknReplica, current.name])

  useEffect(() => {
    if (!fknReplica || current.shared) return
    void onEnsureShared(current.id).then((updated) => {
      if (updated) setCurrent(updated)
    }).catch(() => {})
  }, [current.id, current.shared, fknReplica, onEnsureShared])

  const handleCopyToFkn = async () => {
    if (!onCopyToFknAndShare) return
    setBusy(true)
    setError(null)
    try {
      const updated = await onCopyToFknAndShare(current.id)
      if (updated) setCurrent(updated)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to copy file to FKN Storage')
    } finally {
      setBusy(false)
    }
  }

  const handleCopy = async () => {
    if (!shareUrl) return
    setBusy(true)
    setError(null)
    try {
      if (!current.shared) {
        const updated = await onEnsureShared(current.id)
        if (updated) setCurrent(updated)
      }
      await navigator.clipboard?.writeText(shareUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to copy link')
    } finally {
      setBusy(false)
    }
  }

  const handleStop = async () => {
    setBusy(true)
    setError(null)
    try {
      const updated = await onStopSharing(current.id)
      if (updated) setCurrent(updated)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke link')
      setBusy(false)
    }
  }

  return (
    <Modal title={`Share "${current.name}"`} onClose={onClose}>
      {!fknReplica ? (
        <div style={{ display: 'grid', gap: 10 }}>
          <div style={{ fontSize: '0.875rem', color: 'var(--muted)' }}>
            This file is stored only on an external backend. Copy an encrypted replica to FKN Storage to generate a public link.
          </div>
          {onCopyToFknAndShare && (
            <div>
              <button className="btn primary" type="button" disabled={busy} onClick={() => void handleCopyToFkn()}>
                {busy ? 'Copying to FKN...' : 'Copy to FKN & create link'}
              </button>
            </div>
          )}
        </div>
      ) : (
        <div css={shareUrlBoxStyle}>
          <input
            className="field"
            type="text"
            readOnly
            value={shareUrl}
            aria-label="Share link"
            onClick={(e) => (e.target as HTMLInputElement).select()}
          />
          <button className="btn primary" type="button" disabled={busy || !shareUrl} onClick={() => void handleCopy()}>
            {copied ? <Check size={15} /> : <Copy size={15} />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      )}
      {error && <div className="error-line">{error}</div>}
      <div className="actions">
        {current.shared && (
          <button className="btn danger" type="button" disabled={busy} onClick={() => void handleStop()}>
            <Link2Off size={15} />
            {busy ? 'Rotating key...' : 'Stop sharing'}
          </button>
        )}
        <button className="btn" type="button" disabled={busy} onClick={onClose}>Done</button>
      </div>
    </Modal>
  )
}

export const ConfirmDialog = ({
  title,
  message,
  confirmLabel,
  danger,
  onClose,
  onConfirm,
}: {
  title: string
  message: string
  confirmLabel: string
  danger?: boolean
  onClose: () => void
  onConfirm: () => Promise<void>
}) => {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleConfirm = async () => {
    setBusy(true)
    setError(null)
    try {
      await onConfirm()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Operation failed')
      setBusy(false)
    }
  }

  return (
    <Modal title={title} onClose={onClose}>
      <div>{message}</div>
      {error && <div className="error-line">{error}</div>}
      <div className="actions">
        <button className="btn" type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className={`btn ${danger ? 'danger' : 'primary'}`} type="button" disabled={busy} onClick={() => void handleConfirm()}>
          {busy ? 'Working...' : confirmLabel}
        </button>
      </div>
    </Modal>
  )
}

export const OrphansDialog = ({
  orphans,
  scanning,
  onClose,
  onDeleteAll,
}: {
  orphans: StoredObjectInfo[]
  scanning: boolean
  onClose: () => void
  onDeleteAll: (urls: string[]) => Promise<void>
}) => {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const totalBytes = orphans.reduce((n, o) => n + o.size, 0)

  const handleDelete = async () => {
    setBusy(true)
    setError(null)
    try {
      await onDeleteAll(orphans.map((o) => o.url))
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete unused files')
      setBusy(false)
    }
  }

  return (
    <Modal title="Unused storage objects" onClose={onClose}>
      {scanning ? (
        <div>Checking objects...</div>
      ) : orphans.length === 0 ? (
        <div>No unused objects found.</div>
      ) : (
        <>
          <div>
            {orphans.length} unused {orphans.length === 1 ? 'object' : 'objects'} ({formatBytes(totalBytes)}) can be removed to free quota.
          </div>
          <div css={orphanListStyle}>
            {orphans.map((obj) => (
              <div className="row" key={obj.url}>
                <span className="id">{obj.url.split('/').pop()}</span>
                <span className="meta">{formatBytes(obj.size)} · {formatTimestamp(obj.created)}</span>
              </div>
            ))}
          </div>
        </>
      )}
      {error && <div className="error-line">{error}</div>}
      <div className="actions">
        <button className="btn" type="button" disabled={busy} onClick={onClose}>Close</button>
        {orphans.length > 0 && !scanning && (
          <button className="btn danger" type="button" disabled={busy} onClick={() => void handleDelete()}>
            {busy ? 'Deleting...' : 'Delete unused'}
          </button>
        )}
      </div>
    </Modal>
  )
}
