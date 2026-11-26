import { css } from '@emotion/react'
import {
  CheckCircle2,
  Copy,
  FolderOpen,
  HardDrive,
  Lock,
  LockOpen,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'wouter'

import {
  checkLocalHandleState,
  pickLocalDirectory,
  requestLocalHandlePermission,
  type AdapterTestResult,
  type LocalHandleState,
} from '../drive/adapters'
import { useDrive, useDriveSnapshot } from '../drive/hooks'
import { getFileReplicas } from '../drive/index-codec'
import { formatBytes } from '../drive/tree'
import { FKN_BACKEND_ID, type ExternalBackendConfig } from '../drive/types'
import { BackendFormDialog } from './backend-form-dialog'
import { ConfirmDialog } from './dialogs'

const wrapStyle = css`
  display: grid;
  gap: 16px;
  max-width: 820px;

  .head-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;

    h1 {
      margin: 0;
      font-size: 1.125rem;
      font-weight: 700;
    }

    .head-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
  }

  .card {
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--surface);
    padding: 16px;
    display: grid;
    gap: 10px;
  }

  .card-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }

  .card-title {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;

    strong {
      font-size: 0.9375rem;
    }
  }

  .card-sub {
    color: var(--muted);
    font-size: 0.8125rem;
    overflow-wrap: anywhere;
  }

  .badges {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 22px;
    padding: 0 8px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--sunken);
    color: var(--muted);
    font-size: 0.75rem;
    font-weight: 600;

    &.primary {
      border-color: var(--accent);
      background: var(--accent-wash);
      color: var(--text);
    }

    &.ok {
      color: var(--ok);
    }

    &.warn {
      color: var(--warn);
    }
  }

  .card-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .btn {
    height: 32px;
    padding: 0 11px;
    border-radius: 7px;
    border: 1px solid var(--border);
    background: var(--control);
    color: var(--text);
    font-size: 0.8125rem;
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
      color: var(--danger);
    }
  }

  .test-note {
    font-size: 0.8125rem;
    color: var(--muted);

    &[data-ok='true'] {
      color: var(--ok);
    }

    &[data-ok='false'] {
      color: var(--danger);
    }
  }

  .footer-link {
    font-size: 0.8125rem;
    color: var(--muted);

    a {
      color: var(--accent);
      font-weight: 600;
    }
  }
`

const kindLabel = (kind: ExternalBackendConfig['kind']): string => {
  if (kind === 's3') return 'S3'
  if (kind === 'webdav') return 'WebDAV'
  return 'Local folder'
}

const describeTarget = (backend: ExternalBackendConfig): string => {
  if (backend.kind === 's3') {
    const prefix = backend.prefix ? `/${backend.prefix}` : ''
    return `${backend.endpoint} (${backend.bucket}${prefix})`
  }
  if (backend.kind === 'webdav') {
    const prefix = backend.prefix ? `/${backend.prefix}` : ''
    return `${backend.baseUrl}${prefix}`
  }
  return backend.folderName || 'Folder on this device'
}

export const StorageView = () => {
  const { router, handleStore, store } = useDrive()
  const snap = useDriveSnapshot()
  const { backendsConfig, quota, index } = snap

  const [formModal, setFormModal] = useState<{ open: true, edit: ExternalBackendConfig | null } | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<ExternalBackendConfig | null>(null)
  const [confirmResetBackends, setConfirmResetBackends] = useState(false)
  const [testResults, setTestResults] = useState<Record<string, AdapterTestResult>>({})
  const [testingId, setTestingId] = useState<string | null>(null)
  const [syncProgress, setSyncProgress] = useState<{ done: number, total: number } | null>(null)
  const [syncStatus, setSyncStatus] = useState<string | null>(null)
  const [localStates, setLocalStates] = useState<Record<string, LocalHandleState>>({})
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    const locals = backendsConfig.backends.filter((b) => b.kind === 'local')
    if (locals.length === 0) return
    void Promise.all(
      locals.map(async (b) => {
        const state = await checkLocalHandleState(handleStore, router.getLocalHandleKey(b.id)).catch(
          () => 'missing' as const,
        )
        return [b.id, state] as const
      }),
    ).then((pairs) => {
      if (!active) return
      setLocalStates(Object.fromEntries(pairs))
    })
    return () => { active = false }
  }, [backendsConfig.backends, handleStore, router])

  const fileCountsByBackend = useMemo(() => {
    const total = new Map<string, number>()
    const exclusive = new Map<string, number>()
    for (const entry of Object.values(index.entries)) {
      if (entry.kind !== 'file') continue
      const ready = getFileReplicas(entry).filter((r) => r.status === 'ready')
      for (const rep of ready) {
        total.set(rep.backendId, (total.get(rep.backendId) ?? 0) + 1)
      }
      if (ready.length === 1 && ready[0]) {
        const onlyId = ready[0].backendId
        exclusive.set(onlyId, (exclusive.get(onlyId) ?? 0) + 1)
      }
    }
    return { total, exclusive }
  }, [index.entries])

  const hasAnyMirror = backendsConfig.fknMirror || backendsConfig.backends.some((b) => b.mirror)

  const runAction = async (fn: () => Promise<unknown>) => {
    setError(null)
    try {
      await fn()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed')
    }
  }

  const handleTest = async (id: string, cfg: ExternalBackendConfig | typeof FKN_BACKEND_ID) => {
    setTestingId(id)
    setError(null)
    try {
      const result = await router.testBackend(cfg)
      setTestResults((prev) => ({ ...prev, [id]: result }))
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [id]: {
          ok: false,
          canWrite: false,
          message: err instanceof Error ? err.message : 'Connection test failed',
        },
      }))
    } finally {
      setTestingId(null)
    }
  }

  const handleReconnectFolder = async (backend: ExternalBackendConfig) => {
    if (backend.kind !== 'local') return
    setError(null)
    try {
      const handle = await pickLocalDirectory()
      await handleStore.set(router.getLocalHandleKey(backend.id), handle)
      setLocalStates((prev) => ({ ...prev, [backend.id]: 'granted' }))
      if (handle.name !== backend.folderName) {
        await store.updateBackend({ ...backend, folderName: handle.name })
      }
    } catch (err) {
      if ((err as { name?: string } | null)?.name === 'AbortError') return
      setError(err instanceof Error ? err.message : 'Failed to connect local folder')
    }
  }

  const handleGrantPermission = async (backend: ExternalBackendConfig) => {
    if (backend.kind !== 'local') return
    setError(null)
    const nextState = await requestLocalHandlePermission(handleStore, router.getLocalHandleKey(backend.id))
    setLocalStates((prev) => ({ ...prev, [backend.id]: nextState }))
    if (nextState !== 'granted') {
      setError('Permission to access the local folder was not granted.')
    }
  }

  const handleSyncMirrors = async (targetId?: string) => {
    setError(null)
    setSyncStatus(null)
    try {
      const res = await store.syncMirrors(targetId, (done, total) => {
        setSyncProgress({ done, total })
      })
      setSyncProgress(null)
      setSyncStatus(
        res.synced === 0 && res.failed === 0
          ? 'All files are already mirrored.'
          : `Mirrored ${res.synced} ${res.synced === 1 ? 'file' : 'files'}${res.failed > 0 ? `, ${res.failed} failed` : ''}.`,
      )
    } catch (err) {
      setSyncProgress(null)
      setError(err instanceof Error ? err.message : 'Mirror sync failed')
    }
  }

  return (
    <div css={wrapStyle}>
      <div className="head-row">
        <h1>Storage backends</h1>
        <div className="head-actions">
          {hasAnyMirror && (
            <button
              className="btn"
              type="button"
              disabled={syncProgress !== null}
              onClick={() => void handleSyncMirrors()}
            >
              <RefreshCw size={14} />
              {syncProgress ? `Syncing ${syncProgress.done}/${syncProgress.total}` : 'Sync mirrors'}
            </button>
          )}
          <button
            className="btn primary"
            type="button"
            onClick={() => setFormModal({ open: true, edit: null })}
          >
            <Plus size={15} />
            Add backend
          </button>
        </div>
      </div>

      {snap.backendsError && (
        <div className="card" role="alert">
          <div className="test-note" data-ok="false">
            Could not load external storage settings: {snap.backendsError}
          </div>
          <div className="card-actions">
            <button className="btn" type="button" onClick={() => void runAction(() => store.refresh())}>
              Retry
            </button>
            <button className="btn danger" type="button" onClick={() => setConfirmResetBackends(true)}>
              Reset storage settings
            </button>
          </div>
        </div>
      )}
      {error && <div className="test-note" data-ok="false" role="alert">{error}</div>}
      {syncStatus && <div className="test-note" data-ok="true">{syncStatus}</div>}

      <div className="card" data-backend-id={FKN_BACKEND_ID}>
        <div className="card-head">
          <div>
            <div className="card-title">
              <HardDrive size={17} />
              <strong>FKN Storage</strong>
              <div className="badges">
                <span className="pill ok">
                  <Lock size={11} />
                  Encrypted
                </span>
                {backendsConfig.defaultBackendId === FKN_BACKEND_ID && (
                  <span className="pill primary">
                    <CheckCircle2 size={11} />
                    Primary
                  </span>
                )}
                {backendsConfig.fknMirror && backendsConfig.defaultBackendId !== FKN_BACKEND_ID && (
                  <span className="pill">
                    <Copy size={11} />
                    Mirror
                  </span>
                )}
              </div>
            </div>
            <div className="card-sub">
              {quota
                ? `${formatBytes(quota.usedBytes)} of ${formatBytes(quota.limitBytes)} used · ${fileCountsByBackend.total.get(FKN_BACKEND_ID) ?? 0} files`
                : `${fileCountsByBackend.total.get(FKN_BACKEND_ID) ?? 0} files`}
            </div>
          </div>

          <div className="card-actions">
            {backendsConfig.defaultBackendId !== FKN_BACKEND_ID && (
              <>
                <button
                  className="btn"
                  type="button"
                  onClick={() => void runAction(() => store.setDefaultBackend(FKN_BACKEND_ID))}
                >
                  Set as primary
                </button>
                <button
                  className="btn"
                  type="button"
                  onClick={() => void runAction(() => store.setBackendMirror(FKN_BACKEND_ID, !backendsConfig.fknMirror))}
                >
                  {backendsConfig.fknMirror ? 'Disable mirror' : 'Mirror backups'}
                </button>
              </>
            )}
            <button
              className="btn"
              type="button"
              disabled={testingId === FKN_BACKEND_ID}
              onClick={() => void handleTest(FKN_BACKEND_ID, FKN_BACKEND_ID)}
            >
              <PlugZap size={14} />
              Test
            </button>
          </div>
        </div>
        {testResults[FKN_BACKEND_ID] && (
          <div className="test-note" data-ok={testResults[FKN_BACKEND_ID].ok ? 'true' : 'false'}>
            {testResults[FKN_BACKEND_ID].message}
          </div>
        )}
      </div>

      {backendsConfig.backends.map((backend) => {
        const isPrimary = backendsConfig.defaultBackendId === backend.id
        const test = testResults[backend.id]
        const fileCount = fileCountsByBackend.total.get(backend.id) ?? 0
        const localState = backend.kind === 'local' ? localStates[backend.id] : undefined
        const needsGrant = localState === 'prompt'
        const disconnectedLocal = localState === 'missing' || localState === 'denied'
        return (
          <div className="card" key={backend.id} data-backend-id={backend.id}>
            <div className="card-head">
              <div>
                <div className="card-title">
                  <strong>{backend.name}</strong>
                  <div className="badges">
                    <span className="pill">{kindLabel(backend.kind)}</span>
                    {backend.encrypted ? (
                      <span className="pill ok">
                        <Lock size={11} />
                        Encrypted
                      </span>
                    ) : (
                      <span className="pill warn">
                        <LockOpen size={11} />
                        Unencrypted
                      </span>
                    )}
                    {isPrimary && (
                      <span className="pill primary">
                        <CheckCircle2 size={11} />
                        Primary
                      </span>
                    )}
                    {backend.mirror && !isPrimary && (
                      <span className="pill">
                        <Copy size={11} />
                        Mirror
                      </span>
                    )}
                  </div>
                </div>
                <div className="card-sub">
                  {describeTarget(backend)} · {fileCount} {fileCount === 1 ? 'file' : 'files'}
                </div>
              </div>

              <div className="card-actions">
                {needsGrant && (
                  <button
                    className="btn primary"
                    type="button"
                    onClick={() => void handleGrantPermission(backend)}
                  >
                    <FolderOpen size={14} />
                    Grant access
                  </button>
                )}
                {disconnectedLocal && (
                  <button
                    className="btn primary"
                    type="button"
                    onClick={() => void handleReconnectFolder(backend)}
                  >
                    <FolderOpen size={14} />
                    Reconnect folder
                  </button>
                )}
                {!isPrimary && (
                  <button
                    className="btn"
                    type="button"
                    onClick={() => void runAction(() => store.setDefaultBackend(backend.id))}
                  >
                    Set as primary
                  </button>
                )}
                {!isPrimary && (
                  <button
                    className="btn"
                    type="button"
                    onClick={() => void runAction(() => store.setBackendMirror(backend.id, !backend.mirror))}
                  >
                    {backend.mirror ? 'Disable mirror' : 'Mirror backups'}
                  </button>
                )}
                {backend.mirror && !isPrimary && (
                  <button
                    className="btn"
                    type="button"
                    disabled={syncProgress !== null}
                    onClick={() => void handleSyncMirrors(backend.id)}
                  >
                    <RefreshCw size={14} />
                    Sync now
                  </button>
                )}
                <button
                  className="btn"
                  type="button"
                  disabled={testingId === backend.id}
                  onClick={() => void handleTest(backend.id, backend)}
                >
                  <PlugZap size={14} />
                  Test
                </button>
                <button
                  className="btn"
                  type="button"
                  onClick={() => setFormModal({ open: true, edit: backend })}
                >
                  <Pencil size={14} />
                  Edit
                </button>
                <button
                  className="btn danger"
                  type="button"
                  onClick={() => setConfirmRemove(backend)}
                >
                  <Trash2 size={14} />
                  Remove
                </button>
              </div>
            </div>
            {test && (
              <div className="test-note" data-ok={test.ok && test.canWrite ? 'true' : 'false'}>
                {test.message}
                {test.corsHint ? ` ${test.corsHint}` : ''}
              </div>
            )}
          </div>
        )
      })}

      <div className="footer-link">
        <Link href="/privacy">Privacy &amp; storage disclosure</Link>
      </div>

      {formModal && (
        <BackendFormDialog
          initial={formModal.edit}
          defaultBackendId={backendsConfig.defaultBackendId}
          handleStore={handleStore}
          localHandleKey={formModal.edit ? router.getLocalHandleKey(formModal.edit.id) : undefined}
          hasStoredFiles={formModal.edit ? (fileCountsByBackend.total.get(formModal.edit.id) ?? 0) > 0 : false}
          hasLocalHandle={formModal.edit?.kind === 'local' ? (localStates[formModal.edit.id] ?? 'missing') !== 'missing' : false}
          onClose={() => setFormModal(null)}
          onTest={(draft, stagedHandle) => router.testBackend(draft, { localHandleOverride: stagedHandle })}
          onSave={async (cfg, opts) => {
            if (formModal.edit) {
              await store.updateBackend(cfg)
              if (opts.stagedHandle) {
                await handleStore.set(router.getLocalHandleKey(cfg.id), opts.stagedHandle)
                setLocalStates((prev) => ({ ...prev, [cfg.id]: 'granted' }))
              }
              if (opts.setAsPrimary) await store.setDefaultBackend(cfg.id)
              else if (backendsConfig.defaultBackendId === cfg.id && !opts.setAsPrimary) {
                await store.setDefaultBackend(FKN_BACKEND_ID)
              }
            } else {
              await store.addBackend(cfg, { setAsPrimary: opts.setAsPrimary })
              if (opts.stagedHandle) {
                await handleStore.set(router.getLocalHandleKey(cfg.id), opts.stagedHandle)
                setLocalStates((prev) => ({ ...prev, [cfg.id]: 'granted' }))
              }
            }
          }}
        />
      )}

      {confirmResetBackends && (
        <ConfirmDialog
          title="Reset storage settings?"
          message="This clears custom S3, WebDAV, and local backend configurations and resets default uploads to FKN Storage."
          confirmLabel="Reset"
          danger
          onClose={() => setConfirmResetBackends(false)}
          onConfirm={() => store.resetBackendsConfig().then(() => undefined)}
        />
      )}

      {confirmRemove && (
        <ConfirmDialog
          title={`Remove "${confirmRemove.name}"?`}
          message={
            (fileCountsByBackend.exclusive.get(confirmRemove.id) ?? 0) > 0
              ? `${fileCountsByBackend.exclusive.get(confirmRemove.id)} ${fileCountsByBackend.exclusive.get(confirmRemove.id) === 1 ? 'file is' : 'files are'} stored only on this backend and will become unreadable unless copied elsewhere first.`
              : 'Remove this storage backend configuration from Drive? Existing remote files are left untouched.'
          }
          confirmLabel="Remove"
          danger
          onClose={() => setConfirmRemove(null)}
          onConfirm={() => store.removeBackend(confirmRemove.id).then(() => undefined)}
        />
      )}
    </div>
  )
}
