import type { BackendConfig, BackendEntry } from '../../domain/types'
import type { FormField, SignIn, StorageForm } from './form'

import { showDirectoryPicker } from '@banou/ponyfill'
import { css } from '@emotion/react'
import { useLayoutEffect, useRef, useState } from 'react'

import { canMoveFiles } from '../../app/folders'
import { useSession } from '../context'
import Button from '../shared/button'
import Checkbox from '../shared/checkbox'
import ConfirmDialog from '../shared/confirm-dialog'
import Dialog, { dialogActions, dialogError } from '../shared/dialog'
import { messageOf } from '../shared/message'
import { cancelled } from '../shared/picker'
import { amountsLine, testLine } from './describe'
import { fieldsStyle, noteStyle, ProblemLine, SelectField, TextField } from './fields'
import { checkForm, emptyForm, formOf } from './form'

const frameStyle = css`
  &[open] {
    display: flex;
    flex-direction: column;
  }

  h2 { flex: none; }

  form {
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
`

const footerStyle = css`
  display: grid;
  flex: none;
  gap: 8px;
  margin: 0 -20px -20px;
  padding: 12px 20px 20px;
  border-top: 1px solid var(--border);

  & > p { margin: 0; }
  & > div { margin-top: 4px; }
`

const folderStyle = css`
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  font-size: 14px;

  span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`

type Problem = { field: FormField, message: string }

const KIND_OPTIONS: Array<{ value: string, label: string }> = [
  { value: 's3', label: 'S3' },
  { value: 'webdav', label: 'WebDAV' },
  { value: 'local', label: 'Folder on this device' },
]

const SIGN_INS: Array<{ value: SignIn, label: string }> = [
  { value: 'none', label: 'None' },
  { value: 'password', label: 'Password' },
  { value: 'token', label: 'Token' },
]

export const canPickFolder = () => typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'

type Props = { entry: BackendEntry | null, onClose: () => void }

/**
 * Adds a storage, or edits one. Save checks the fields, then tests the storage, and keeps it only when the test passes.
 * A site storage has no session to test before it is added, and is signed in to from its row.
 */
const StorageDialog = ({ entry, onClose }: Props) => {
  const session = useSession()
  const [form, setForm] = useState<StorageForm>(() => (entry ? formOf(entry) : emptyForm('s3')))
  const [folder, setFolder] = useState<FileSystemDirectoryHandle | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [line, setLine] = useState<{ text: string, ok: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [isSynced, setIsSynced] = useState(false)
  const [question, setQuestion] = useState<{ sentence: string, onConfirm: () => Promise<void> } | null>(null)
  const fields = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!problem) return
    const invalid = fields.current?.querySelector<HTMLElement>('[aria-invalid="true"]')
    invalid?.focus()
    fields.current?.querySelector('[role="alert"]')?.scrollIntoView({ block: 'nearest' })
  }, [problem])

  const set = (change: Partial<StorageForm>) => {
    setForm(current => ({ ...current, ...change }))
    setProblem(null)
    setLine(null)
  }

  const field = (key: FormField, label: string, options: { type?: 'password', verbatim?: boolean, placeholder?: string } = {}) => (
    <TextField
      label={label}
      field={key}
      value={form[key]}
      problem={problem}
      onInput={value => set({ [key]: value })}
      {...options}
    />
  )

  const tested = async (): Promise<BackendConfig | null> => {
    const checked = checkForm(form, session.storage.services, entry !== null)
    const missing = form.kind === 'local' && !entry && !folder ? { field: 'folder' as const, message: 'Choose a folder.' } : null
    if ('field' in checked || missing) {
      setProblem('field' in checked ? checked : missing)
      return null
    }
    // A folder storage edited on a device that has no folder for it has nothing to test here.
    if (form.kind === 'local' && entry && !folder && await session.storage.status(entry.id) === 'needs-folder') {
      return checked.config
    }
    if (form.kind === 'site') return checked.config
    setBusy(true)
    setLine(null)
    const result = await session.storage.test({ ...checked.config, id: entry?.id ?? 'new' }, folder ?? undefined)
      .catch(() => ({ ok: false, reason: 'unreachable' }) as const)
    setBusy(false)
    setLine({ text: testLine(result, form.kind), ok: result.ok })
    return result.ok ? checked.config : null
  }

  // A folder that is kept like Drive is no storage: Drive forgets one that was, and its files stay where they are.
  const canSync = form.kind === 'local' && !form.encrypted && canMoveFiles()

  const save = async () => {
    const config = await tested()
    if (!config) return
    setBusy(true)
    try {
      if (canSync && isSynced) {
        const handle = folder ?? (entry && await session.storage.folder(entry.id))
        if (!handle) {
          setProblem({ field: 'folder', message: 'Choose a folder.' })
          return setBusy(false)
        }
        const onConfirm = async () => {
          if (entry) await session.storage.remove(entry.id)
          await session.folders.add(handle, config.name)
          onClose()
        }
        const sentence = amountsLine(await session.folders.preview(handle, entry?.id))
        if (!sentence) return await onConfirm()
        setQuestion({ sentence, onConfirm })
        return setBusy(false)
      }
      if (entry) await session.storage.update(entry.id, config)
      const id = entry?.id ?? await session.storage.add(config)
      if (folder) await session.storage.linkFolder(id, folder)
      onClose()
    } catch (error) {
      setLine({ text: messageOf(error), ok: false })
      setBusy(false)
    }
  }

  const choose = async () => {
    try {
      const picked = await showDirectoryPicker({ mode: 'readwrite' })
      setFolder(picked)
      setProblem(null)
      setLine(null)
    } catch (error) {
      if (!cancelled(error)) setLine({ text: messageOf(error), ok: false })
    }
  }

  const sites = session.storage.services.map(service => ({ value: `site:${service.id}`, label: service.name }))
  const own = entry?.kind === 'site' && !sites.some(site => site.value === `site:${entry.provider}`)
  const kinds = [
    ...KIND_OPTIONS.filter(option => option.value !== 'local' || canPickFolder() || entry?.kind === 'local'),
    ...sites,
    ...(own ? [{ value: `site:${entry.provider}`, label: 'Another service' }] : []),
  ]
  const kind = form.kind === 'site' ? `site:${form.provider}` : form.kind
  const nativeOf = (provider: string) => session.storage.services.some(service => service.id === provider && service.native)
  const setKind = (value: string) => {
    if (!value.startsWith('site:')) return set({ kind: value as StorageForm['kind'] })
    const provider = value.slice(5)
    set({ kind: 'site', provider, ...(nativeOf(provider) ? {} : { native: false }) })
  }
  const site = form.kind === 'site'

  if (question) return <ConfirmDialog title="Sync both ways" confirm="Add" kind="primary" {...question} onClose={() => setQuestion(null)} />
  return (
    <Dialog css={frameStyle} title={entry ? 'Edit storage' : 'Add storage'} onClose={onClose}>
      <form
        onSubmit={event => {
          event.preventDefault()
          void save()
        }}
      >
        <div ref={fields} css={fieldsStyle}>
          <SelectField label="Kind" value={kind} options={kinds} disabled={entry !== null} onChange={setKind} />
          {field('name', 'Name', { verbatim: false })}
          {form.kind === 's3' ? (
            <>
              {field('endpoint', 'Endpoint', { placeholder: 'https://' })}
              {field('region', 'Region')}
              {field('bucket', 'Bucket')}
              {field('accessKeyId', 'Access key ID')}
              {field('secretAccessKey', 'Secret access key', { type: 'password' })}
              {field('prefix', 'Folder (optional)')}
              <Checkbox label="Path-style addresses" checked={form.pathStyle} onChange={pathStyle => set({ pathStyle })} />
            </>
          ) : null}
          {form.kind === 'webdav' ? (
            <>
              {field('url', 'Address', { placeholder: 'https://' })}
              <SelectField label="Sign-in" value={form.signIn} options={SIGN_INS} onChange={signIn => set({ signIn })} />
              {form.signIn === 'password' ? field('username', 'Username') : null}
              {form.signIn === 'password' ? field('password', 'Password', { type: 'password' }) : null}
              {form.signIn === 'token' ? field('token', 'Token', { type: 'password' }) : null}
            </>
          ) : null}
          {form.kind === 'local' ? (
            <div>
              <div css={folderStyle}>
                <Button onClick={() => void choose()}>Choose folder</Button>
                {folder ? <span>{folder.name}</span> : null}
              </div>
              <ProblemLine field="folder" problem={problem} />
            </div>
          ) : null}
          {site && !entry ? (
            <>
              {field('folder', 'Folder', { verbatim: false })}
              {session.storage.extension() && nativeOf(form.provider) ? (
                <Checkbox label="Use my browser's own session" checked={form.native} onChange={native => set({ native })} />
              ) : null}
            </>
          ) : null}
        </div>
        <div css={footerStyle}>
          <Checkbox label="Encrypt files" checked={form.encrypted} disabled={entry !== null} onChange={encrypted => set({ encrypted })} />
          {form.encrypted ? null : <p css={noteStyle} aria-live="polite">File contents, names and folders will be readable on this storage.</p>}
          {canSync ? <Checkbox label="Sync both ways" checked={isSynced} onChange={setIsSynced} /> : null}
          {line ? <p role="status" css={line.ok ? noteStyle : dialogError}>{line.text}</p> : null}
          <div css={dialogActions}>
            {site ? null : <Button disabled={busy} onClick={() => void tested()}>Test</Button>}
            <Button onClick={onClose}>Cancel</Button>
            <Button kind="primary" type="submit" disabled={busy}>Save</Button>
          </div>
        </div>
      </form>
    </Dialog>
  )
}

export default StorageDialog
