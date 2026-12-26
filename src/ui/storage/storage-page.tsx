import type { StorageStatus } from '../../app/storage'
import type { BackendEntry } from '../../domain/types'

import { css } from '@emotion/react'
import { useEffect, useState, useSyncExternalStore } from 'react'

import { useLibrary, useSession } from '../context'
import { usageOf } from '../files/listing'
import Button from '../shared/button'
import ConfirmDialog from '../shared/confirm-dialog'
import { formatSize } from '../shared/format'
import AllowedApps from './allowed-apps'
import BackgroundRun from './background-run'
import FolderRow from './folder-row'
import StorageDialog from './storage-dialog'
import StorageRow from './storage-row'

const style = css`
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: 100%;
  max-width: 760px;
  padding: 16px 20px 24px;
  overflow-y: auto;

  h1 {
    margin: 0;
    font-size: 22px;
    font-weight: 500;
  }
`

const headStyle = css`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
`

const rowsStyle = css`
  margin: 0;
  padding: 0;
  border-top: 1px solid var(--border);
  list-style: none;
`

const listStyle = css`
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  align-items: center;
  margin: 8px 0 0;
  border-top: 1px solid var(--border);
  font-size: 14px;

  dt, dd {
    display: flex;
    align-items: center;
    min-height: 48px;
    margin: 0;
    border-bottom: 1px solid var(--border);
  }

  dt {
    padding-right: clamp(16px, 4vw, 36px);
    color: var(--muted);
  }

  dd {
    flex-wrap: wrap;
    gap: 6px 16px;
    font-variant-numeric: tabular-nums;
  }
`

/** Whether this device can use each added storage, asked again when the storages or a site's session change, or on `refresh`. */
const useStatuses = (backends: ReadonlyMap<string, BackendEntry>) => {
  const { storage } = useSession()
  const [statuses, setStatuses] = useState<ReadonlyMap<string, StorageStatus>>(new Map())
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    let live = true
    void (async () => {
      const ids = [...backends.keys()]
      const found = await Promise.all(ids.map(id => storage.status(id).catch(() => 'ready' as const)))
      if (live) setStatuses(new Map(ids.map((id, at) => [id, found[at] ?? 'ready'])))
    })()
    return () => {
      live = false
    }
  }, [storage, backends, turn])
  useEffect(() => {
    const again = () => setTurn(current => current + 1)
    const stops = [...backends.values()].filter(entry => entry.kind === 'site').map(entry => storage.watch(entry.id, again))
    return () => {
      for (const stop of stops) stop()
    }
  }, [storage, backends])
  return { statuses, refresh: () => setTurn(current => current + 1) }
}

const StoragePage = () => {
  const session = useSession()
  const { view } = useLibrary()
  const usage = usageOf(view)
  const { statuses, refresh } = useStatuses(view.backends)
  const folders = useSyncExternalStore(session.folders.subscribe, session.folders.view)
  const [confirm, setConfirm] = useState(false)
  const [editing, setEditing] = useState<BackendEntry | 'new' | null>(null)
  const added = [...view.backends.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))

  useEffect(() => {
    void session.quota.refresh().catch(() => {})
  }, [session.quota])

  return (
    <section css={style}>
      <div css={headStyle}>
        <h1>Storage</h1>
        <Button onClick={() => setEditing('new')}>Add storage</Button>
      </div>
      <ul css={rowsStyle}>
        <StorageRow entry={null} status="ready" onEdit={setEditing} onStatus={refresh} />
        {added.map(entry => (
          <StorageRow key={entry.id} entry={entry} status={statuses.get(entry.id) ?? 'ready'} onEdit={setEditing} onStatus={refresh} />
        ))}
        {folders.map(folder => <FolderRow key={folder.id} folder={folder} />)}
      </ul>
      <BackgroundRun />
      <AllowedApps />
      <dl css={listStyle}>
        <dt>Files</dt>
        <dd>{usage.files}</dd>
        <dt>File size</dt>
        <dd>{formatSize(usage.size)}</dd>
        <dt>In trash</dt>
        <dd>
          {formatSize(usage.trash)}
          {usage.trash > 0 ? <Button onClick={() => setConfirm(true)}>Empty trash</Button> : null}
        </dd>
      </dl>
      {editing ? (
        <StorageDialog
          entry={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null)
            refresh()
          }}
        />
      ) : null}
      {confirm ? (
        <ConfirmDialog
          title="Empty trash"
          sentence="Everything in the trash will be deleted for good."
          confirm="Empty trash"
          onConfirm={session.emptyTrash}
          onClose={() => setConfirm(false)}
        />
      ) : null}
    </section>
  )
}

export default StoragePage
