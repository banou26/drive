import type { StorageStatus } from '../../app/storage'
import type { BackendEntry } from '../../domain/types'

import { showDirectoryPicker } from '@banou/ponyfill'
import { css } from '@emotion/react'
import { EllipsisVertical } from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'

import { FKN_BACKEND } from '../../domain/types'
import { useLibrary, useQuota, useSession } from '../context'
import Button from '../shared/button'
import ConfirmDialog from '../shared/confirm-dialog'
import { formatSize } from '../shared/format'
import IconButton from '../shared/icon-button'
import Menu from '../shared/menu'
import MenuItem from '../shared/menu-item'
import { messageOf } from '../shared/message'
import Meter from '../shared/meter'
import { cancelled } from '../shared/picker'
import { describeStorage, signInLine, testLine } from './describe'

export const rowStyle = css`
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 18px 0;
  border-bottom: 1px solid var(--border);
`

export const mainStyle = css`
  display: grid;
  flex: 1;
  gap: 8px;
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 14px;
`

export const nameStyle = css`
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: 8px;

  strong {
    font-size: 16px;
    font-weight: 500;
  }

  span {
    color: var(--muted);
    font-size: 13px;
  }
`

export const lineStyle = css`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: var(--muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
`

type Confirm = 'remove' | 'evacuate'

type Props = { entry: BackendEntry | null, status: StorageStatus, onEdit: (entry: BackendEntry) => void, onStatus: () => void }

/** One storage: what it is, its state on this device, and its commands. `entry` is `null` for FKN storage. */
const StorageRow = ({ entry, status, onEdit, onStatus }: Props) => {
  const session = useSession()
  const { view } = useLibrary()
  const quota = useQuota()
  const reconcile = useSyncExternalStore(session.reconciler.subscribe, session.reconciler.view)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [signing, setSigning] = useState(false)
  const { storage } = session
  const id = entry?.id ?? FKN_BACKEND
  const service = entry?.kind === 'site' ? storage.services.find(each => each.id === entry.provider)?.name : undefined
  const lines = describeStorage(entry, view.storage, reconcile.backends.get(id), status, reconcile.running, service)
  const primary = view.storage.primary === id
  const mirrored = entry ? entry.mirror : view.storage.fknMirror

  const run = (work: Promise<unknown>) => {
    setNote(null)
    work.catch((error: unknown) => setNote(messageOf(error)))
  }

  const choose = async () => {
    try {
      await storage.linkFolder(id, await showDirectoryPicker({ mode: 'readwrite' }))
      onStatus()
    } catch (error) {
      if (!cancelled(error)) setNote(messageOf(error))
    }
  }

  const signIn = () => {
    const work = storage.signIn(id)
    setNote(null)
    setSigning(true)
    void work.then(signInLine, () => signInLine('failed')).then(line => {
      setSigning(false)
      setNote(line)
      onStatus()
    })
  }

  const act = () => {
    if (lines.action === 'Choose folder') return void choose()
    if (lines.action === 'Sign in' || lines.action === 'Sign in again') return signIn()
    run(storage.allow(id).then(onStatus))
  }

  const keep = (on: boolean) => run(entry ? storage.setMirror(id, on) : storage.setFknMirror(on))

  const scan = () => {
    if (status === 'needs-sign-in' || status === 'signed-out') return setNote('Sign in first.')
    if (status === 'needs-folder' || status === 'needs-permission') return setNote('Allow folder access first.')
    if (status === 'no-service') return setNote('This service is not available here.')
    setNote(null)
    void session.crawl.refresh(id).then(() => {
      const count = session.crawl.view().byBackend.get(id)?.entries.length ?? 0
      setNote(`${count} ${count === 1 ? 'file' : 'files'} indexed.`)
    }, (error: unknown) => setNote(messageOf(error)))
  }

  const test = (target: BackendEntry) => {
    if (status === 'needs-sign-in' || status === 'signed-out') return setNote('Sign in first.')
    setNote(null)
    void storage.test(target).then(result => setNote(testLine(result)), (error: unknown) => setNote(messageOf(error)))
  }

  const evacuate = () => {
    run(storage.evacuate(id).then(({ removed, kept }) => setNote(`${removed} removed, ${kept} kept.`)))
    setNote('Removing copies')
  }

  return (
    <li css={rowStyle} aria-label={lines.name}>
      <div css={mainStyle}>
        <div css={nameStyle}>
          <strong>{lines.name}</strong>
          <span>{lines.details}</span>
        </div>
        {lines.state || lines.action ? (
          <div css={lineStyle}>
            {lines.state ? <span>{lines.state}</span> : null}
            {lines.action ? <Button disabled={signing} onClick={act}>{signing ? 'Signing in' : lines.action}</Button> : null}
          </div>
        ) : null}
        {!entry && quota ? (
          <>
            <Meter used={quota.usedBytes} limit={quota.limitBytes} label="Storage used" />
            <div css={lineStyle}>{`${formatSize(quota.usedBytes)} of ${formatSize(quota.limitBytes)} used`}</div>
          </>
        ) : null}
        {note ? <div css={lineStyle} role="status">{note}</div> : null}
      </div>
      <IconButton icon={EllipsisVertical} label="More" aria-haspopup="menu" onClick={event => setAnchor(event.currentTarget)} />
      {anchor ? (
        <Menu anchor={anchor} label={lines.name} onClose={() => setAnchor(null)}>
          {primary ? null : <MenuItem onSelect={() => run(storage.setPrimary(id))}>Make default</MenuItem>}
          {primary ? null : (
            <MenuItem onSelect={() => keep(!mirrored)}>{mirrored ? 'Stop keeping a copy here' : 'Keep a copy here'}</MenuItem>
          )}
          {entry ? <MenuItem onSelect={() => onEdit(entry)}>Edit</MenuItem> : null}
          {entry ? <MenuItem onSelect={() => test(entry)}>Test</MenuItem> : null}
          {entry ? <MenuItem onSelect={scan}>Scan files</MenuItem> : null}
          {entry?.kind === 'site' && entry.jar === 'persistent' && status !== 'no-service' && status !== 'needs-sign-in' ? (
            <MenuItem onSelect={() => run(storage.signOut(id).then(onStatus))}>Sign out</MenuItem>
          ) : null}
          {reconcile.backends.has(id) ? null : <MenuItem onSelect={() => setConfirm('evacuate')}>Remove copies</MenuItem>}
          {entry ? <MenuItem onSelect={() => setConfirm('remove')}>Remove</MenuItem> : null}
        </Menu>
      ) : null}
      {confirm === 'evacuate' ? (
        <ConfirmDialog
          title="Remove copies"
          sentence="Copies on this storage will be deleted. Files that exist only here are kept."
          confirm="Remove copies"
          onConfirm={async () => evacuate()}
          onClose={() => setConfirm(null)}
        />
      ) : null}
      {confirm === 'remove' ? (
        <ConfirmDialog
          title="Remove storage"
          sentence="This storage will be removed. Its files are left where they are."
          confirm="Remove"
          onConfirm={() => storage.remove(id)}
          onClose={() => setConfirm(null)}
        />
      ) : null}
    </li>
  )
}

export default StorageRow
