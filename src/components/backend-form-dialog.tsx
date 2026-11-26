import { css } from '@emotion/react'
import { Eye, EyeOff, FolderOpen, Lock, LockOpen, PlugZap } from 'lucide-react'
import type { FormEvent } from 'react'
import { useMemo, useState } from 'react'

import {
  buildS3CorsHintJson,
  isLocalFolderSupported,
  pickLocalDirectory,
  type AdapterTestResult,
  type LocalDirectoryHandle,
  type LocalHandleStore,
} from '../drive/adapters'
import { normalizePrefix } from '../drive/backends-codec'
import type { ExternalBackendConfig, ExternalBackendKind } from '../drive/types'
import { Modal } from './dialogs'

const formStyle = css`
  display: grid;
  gap: 12px;
  max-height: min(76vh, 640px);
  overflow-y: auto;
  padding-right: 2px;

  .tabs {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
    padding: 4px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--sunken);

    button {
      height: 32px;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: var(--muted);
      font-size: 0.8125rem;
      font-weight: 600;
      cursor: pointer;

      &[aria-pressed='true'] {
        background: var(--control-active);
        color: var(--text);
      }
    }
  }

  .field-group {
    display: grid;
    gap: 5px;
    font-size: 0.8125rem;

    label {
      color: var(--muted);
      font-weight: 600;
    }
  }

  .two-col {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }

  .secret-wrap {
    display: flex;
    gap: 6px;

    input {
      flex: 1;
      min-width: 0;
    }

    button {
      width: 38px;
      height: 38px;
      flex: none;
      display: grid;
      place-items: center;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--control);
      color: var(--muted);
      cursor: pointer;
    }
  }

  .check-row {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    font-size: 0.8125rem;
    cursor: pointer;

    input {
      margin-top: 2px;
    }
  }

  .warn-line {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 8px 10px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--sunken);
    color: var(--warn);
    font-size: 0.75rem;
  }

  .status-line {
    padding: 8px 10px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--sunken);
    font-size: 0.8125rem;
    display: grid;
    gap: 4px;

    &[data-ok='true'] {
      color: var(--ok);
    }

    &[data-ok='false'] {
      color: var(--danger);
    }

    .hint {
      color: var(--muted);
      font-size: 0.75rem;
    }
  }

  .cors-box {
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--sunken);
    padding: 8px 10px;
    display: grid;
    gap: 6px;
    font-size: 0.75rem;

    pre {
      margin: 0;
      overflow-x: auto;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      color: var(--muted);
    }
  }

  .text-link {
    border: none;
    background: transparent;
    padding: 0;
    color: var(--accent);
    font-size: 0.75rem;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
  }

  select.field {
    appearance: auto;
  }
`

export const BackendFormDialog = ({
  initial,
  defaultBackendId,
  handleStore,
  localHandleKey,
  hasStoredFiles = false,
  hasLocalHandle = false,
  onClose,
  onTest,
  onSave,
}: {
  initial?: ExternalBackendConfig | null
  defaultBackendId: string
  handleStore: LocalHandleStore
  localHandleKey?: string
  hasStoredFiles?: boolean
  hasLocalHandle?: boolean
  onClose: () => void
  onTest: (draft: ExternalBackendConfig, stagedHandle?: LocalDirectoryHandle | null) => Promise<AdapterTestResult>
  onSave: (
    config: ExternalBackendConfig,
    opts: { setAsPrimary: boolean, stagedHandle?: LocalDirectoryHandle | null },
  ) => Promise<void>
}) => {
  const [backendId] = useState(() => initial?.id ?? crypto.randomUUID())
  const [kind, setKind] = useState<ExternalBackendKind>(initial?.kind ?? 's3')
  const [name, setName] = useState(initial?.name ?? '')
  const [encrypted, setEncrypted] = useState(initial?.encrypted ?? true)
  const [mirror, setMirror] = useState(initial?.mirror ?? false)
  const [setAsPrimary, setSetAsPrimary] = useState(initial ? initial.id === defaultBackendId : false)

  const [endpoint, setEndpoint] = useState(initial?.kind === 's3' ? initial.endpoint : '')
  const [bucket, setBucket] = useState(initial?.kind === 's3' ? initial.bucket : '')
  const [region, setRegion] = useState(initial?.kind === 's3' ? initial.region : 'auto')
  const [accessKeyId, setAccessKeyId] = useState(initial?.kind === 's3' ? initial.accessKeyId : '')
  const [secretAccessKey, setSecretAccessKey] = useState(initial?.kind === 's3' ? initial.secretAccessKey : '')
  const [forcePathStyle, setForcePathStyle] = useState(initial?.kind === 's3' ? Boolean(initial.forcePathStyle) : true)
  const [showS3Cors, setShowS3Cors] = useState(false)

  const [baseUrl, setBaseUrl] = useState(initial?.kind === 'webdav' ? initial.baseUrl : '')
  const [authType, setAuthType] = useState<'none' | 'basic' | 'bearer'>(
    initial?.kind === 'webdav' ? initial.authType : 'basic',
  )
  const [username, setUsername] = useState(initial?.kind === 'webdav' ? (initial.username ?? '') : '')
  const [password, setPassword] = useState(initial?.kind === 'webdav' ? (initial.password ?? '') : '')
  const [token, setToken] = useState(initial?.kind === 'webdav' ? (initial.token ?? '') : '')

  const [prefix, setPrefix] = useState(
    initial?.kind === 's3' || initial?.kind === 'webdav' ? (initial.prefix ?? '') : '',
  )

  const [folderName, setFolderName] = useState(initial?.kind === 'local' ? (initial.folderName ?? '') : '')
  const [stagedHandle, setStagedHandle] = useState<LocalDirectoryHandle | null>(null)

  const [showSecret, setShowSecret] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<AdapterTestResult | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const localSupported = useMemo(() => isLocalFolderSupported(), [])
  const corsHintJson = useMemo(() => buildS3CorsHintJson(), [])
  const lockLocation = Boolean(initial && hasStoredFiles)
  const lockLocalFolder = lockLocation && hasLocalHandle

  const handleClose = () => {
    onClose()
  }

  const buildDraft = (): ExternalBackendConfig => {
    const now = Date.now()
    const createdAt = initial?.createdAt ?? now
    const cleanName = name.trim() || (
      kind === 's3' ? 'S3 bucket' : kind === 'webdav' ? 'WebDAV' : (folderName || 'Local folder')
    )

    if (kind === 's3') {
      const cleanEndpoint = endpoint.trim().replace(/\/+$/, '')
      const parsed = new URL(cleanEndpoint)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('S3 endpoint must start with http:// or https://')
      }
      if (!bucket.trim()) throw new Error('Bucket name is required')
      if (!region.trim()) throw new Error('Region is required')
      if (!accessKeyId.trim() || !secretAccessKey) throw new Error('Access key ID and secret access key are required')
      const cleanPrefix = normalizePrefix(prefix)
      return {
        id: backendId,
        kind: 's3',
        name: cleanName,
        endpoint: parsed.href.replace(/\/+$/, ''),
        bucket: bucket.trim(),
        region: region.trim(),
        accessKeyId: accessKeyId.trim(),
        secretAccessKey,
        ...(cleanPrefix ? { prefix: cleanPrefix } : {}),
        ...(forcePathStyle ? { forcePathStyle: true } : {}),
        encrypted,
        mirror,
        createdAt,
        updatedAt: now,
      }
    }

    if (kind === 'webdav') {
      const cleanUrl = baseUrl.trim().replace(/\/+$/, '')
      const parsed = new URL(cleanUrl)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('WebDAV URL must start with http:// or https://')
      }
      if (authType === 'basic' && (!username.trim() || !password)) {
        throw new Error('Username and password are required for Basic auth')
      }
      if (authType === 'bearer' && !token.trim()) {
        throw new Error('Bearer token is required')
      }
      const cleanPrefix = normalizePrefix(prefix)
      return {
        id: backendId,
        kind: 'webdav',
        name: cleanName,
        baseUrl: parsed.href.replace(/\/+$/, ''),
        authType,
        ...(authType === 'basic' ? { username: username.trim(), password } : {}),
        ...(authType === 'bearer' ? { token: token.trim() } : {}),
        ...(cleanPrefix ? { prefix: cleanPrefix } : {}),
        encrypted,
        mirror,
        createdAt,
        updatedAt: now,
      }
    }

    return {
      id: backendId,
      kind: 'local',
      name: cleanName,
      ...(folderName.trim() ? { folderName: folderName.trim() } : {}),
      encrypted,
      mirror,
      createdAt,
      updatedAt: now,
    }
  }

  const handleChooseFolder = async () => {
    setError(null)
    try {
      const handle = await pickLocalDirectory()
      setStagedHandle(handle)
      setFolderName(handle.name)
      if (!name.trim()) setName(handle.name)
      setTestResult(null)
    } catch (err) {
      if ((err as { name?: string } | null)?.name === 'AbortError') return
      setError(err instanceof Error ? err.message : 'Unable to pick local folder')
    }
  }

  const handleTest = async () => {
    setError(null)
    setTestResult(null)
    let draft: ExternalBackendConfig
    try {
      draft = buildDraft()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Fill in valid backend settings first')
      return
    }
    setTesting(true)
    try {
      const res = await onTest(draft, stagedHandle)
      setTestResult(res)
    } catch (err) {
      setTestResult({
        ok: false,
        canWrite: false,
        message: err instanceof Error ? err.message : 'Connection check failed',
      })
    } finally {
      setTesting(false)
    }
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    let draft: ExternalBackendConfig
    try {
      draft = buildDraft()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Check backend fields')
      return
    }
    const existingHandle = draft.kind === 'local' && !stagedHandle
      ? await handleStore.get(localHandleKey ?? backendId)
      : null
    if (draft.kind === 'local' && !stagedHandle && !existingHandle) {
      setError('Choose a local folder before saving')
      return
    }
    setSaving(true)
    try {
      await onSave(draft, { setAsPrimary, stagedHandle })
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save backend')
      setSaving(false)
    }
  }

  return (
    <Modal title={initial ? `Edit "${initial.name}"` : 'Add storage backend'} onClose={handleClose}>
      <form css={formStyle} onSubmit={(e) => void handleSubmit(e)}>
        {!initial && (
          <div className="tabs" role="group" aria-label="Backend type">
            <button
              type="button"
              aria-pressed={kind === 's3'}
              onClick={() => { setKind('s3'); setTestResult(null); setError(null) }}
            >
              S3-compatible
            </button>
            <button
              type="button"
              aria-pressed={kind === 'webdav'}
              onClick={() => { setKind('webdav'); setTestResult(null); setError(null) }}
            >
              WebDAV
            </button>
            <button
              type="button"
              aria-pressed={kind === 'local'}
              onClick={() => { setKind('local'); setTestResult(null); setError(null) }}
            >
              Local folder
            </button>
          </div>
        )}

        <div className="field-group">
          <label htmlFor="backend-name">Display name</label>
          <input
            id="backend-name"
            className="field"
            type="text"
            placeholder={kind === 's3' ? 'Cloudflare R2' : kind === 'webdav' ? 'Home WebDAV' : 'External SSD'}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
            disabled={saving}
          />
        </div>

        {kind === 's3' && (
          <>
            <div className="field-group">
              <label htmlFor="s3-endpoint">Endpoint URL</label>
              <input
                id="s3-endpoint"
                className="field"
                type="url"
                placeholder="https://<account>.r2.cloudflarestorage.com"
                value={endpoint}
                onChange={(e) => setEndpoint(e.currentTarget.value)}
                disabled={saving || lockLocation}
              />
            </div>

            <div className="two-col">
              <div className="field-group">
                <label htmlFor="s3-bucket">Bucket</label>
                <input
                  id="s3-bucket"
                  className="field"
                  type="text"
                  placeholder="my-drive-bucket"
                  value={bucket}
                  onChange={(e) => setBucket(e.currentTarget.value)}
                  disabled={saving || lockLocation}
                />
              </div>
              <div className="field-group">
                <label htmlFor="s3-region">Region</label>
                <input
                  id="s3-region"
                  className="field"
                  type="text"
                  placeholder="auto"
                  value={region}
                  onChange={(e) => setRegion(e.currentTarget.value)}
                  disabled={saving}
                />
              </div>
            </div>

            <div className="field-group">
              <label htmlFor="s3-access-key">Access key ID</label>
              <input
                id="s3-access-key"
                className="field"
                type="text"
                value={accessKeyId}
                onChange={(e) => setAccessKeyId(e.currentTarget.value)}
                disabled={saving}
              />
            </div>

            <div className="field-group">
              <label htmlFor="s3-secret-key">Secret access key</label>
              <div className="secret-wrap">
                <input
                  id="s3-secret-key"
                  className="field"
                  type={showSecret ? 'text' : 'password'}
                  value={secretAccessKey}
                  onChange={(e) => setSecretAccessKey(e.currentTarget.value)}
                  disabled={saving}
                />
                <button
                  type="button"
                  aria-label={showSecret ? 'Hide secret' : 'Show secret'}
                  onClick={() => setShowSecret((v) => !v)}
                >
                  {showSecret ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </div>

            <div className="field-group">
              <label htmlFor="s3-prefix">Path prefix (optional)</label>
              <input
                id="s3-prefix"
                className="field"
                type="text"
                placeholder="drive"
                value={prefix}
                onChange={(e) => setPrefix(e.currentTarget.value)}
                disabled={saving || lockLocation}
              />
            </div>

            <label className="check-row">
              <input
                type="checkbox"
                checked={forcePathStyle}
                onChange={(e) => setForcePathStyle(e.currentTarget.checked)}
                disabled={saving || lockLocation}
              />
              <span>Use path-style requests</span>
            </label>

            <button className="text-link" type="button" onClick={() => setShowS3Cors((v) => !v)}>
              {showS3Cors ? 'Hide CORS policy example' : 'Show CORS policy example'}
            </button>
            {showS3Cors && (
              <div className="cors-box">
                <pre>{corsHintJson}</pre>
              </div>
            )}
          </>
        )}

        {kind === 'webdav' && (
          <>
            <div className="field-group">
              <label htmlFor="dav-url">WebDAV URL</label>
              <input
                id="dav-url"
                className="field"
                type="url"
                placeholder="https://cloud.example.com/remote.php/dav/files/user"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.currentTarget.value)}
                disabled={saving || lockLocation}
              />
            </div>

            <div className="field-group">
              <label htmlFor="dav-auth">Authentication</label>
              <select
                id="dav-auth"
                className="field"
                value={authType}
                onChange={(e) => setAuthType(e.currentTarget.value as 'none' | 'basic' | 'bearer')}
                disabled={saving}
              >
                <option value="basic">Basic (username + password)</option>
                <option value="bearer">Bearer token</option>
                <option value="none">None</option>
              </select>
            </div>

            {authType === 'basic' && (
              <div className="two-col">
                <div className="field-group">
                  <label htmlFor="dav-user">Username</label>
                  <input
                    id="dav-user"
                    className="field"
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.currentTarget.value)}
                    disabled={saving}
                  />
                </div>
                <div className="field-group">
                  <label htmlFor="dav-pass">Password</label>
                  <div className="secret-wrap">
                    <input
                      id="dav-pass"
                      className="field"
                      type={showSecret ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.currentTarget.value)}
                      disabled={saving}
                    />
                    <button
                      type="button"
                      aria-label={showSecret ? 'Hide password' : 'Show password'}
                      onClick={() => setShowSecret((v) => !v)}
                    >
                      {showSecret ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {authType === 'bearer' && (
              <div className="field-group">
                <label htmlFor="dav-token">Bearer token</label>
                <div className="secret-wrap">
                  <input
                    id="dav-token"
                    className="field"
                    type={showSecret ? 'text' : 'password'}
                    value={token}
                    onChange={(e) => setToken(e.currentTarget.value)}
                    disabled={saving}
                  />
                  <button
                    type="button"
                    aria-label={showSecret ? 'Hide token' : 'Show token'}
                    onClick={() => setShowSecret((v) => !v)}
                  >
                    {showSecret ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
              </div>
            )}

            <div className="field-group">
              <label htmlFor="dav-prefix">Subfolder prefix (optional)</label>
              <input
                id="dav-prefix"
                className="field"
                type="text"
                placeholder="Drive"
                value={prefix}
                onChange={(e) => setPrefix(e.currentTarget.value)}
                disabled={saving || lockLocation}
              />
            </div>
          </>
        )}

        {kind === 'local' && (
          <div className="field-group">
            <label>Folder on this device</label>
            {localSupported ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <button
                  className="btn"
                  type="button"
                  onClick={() => void handleChooseFolder()}
                  disabled={saving || lockLocalFolder}
                >
                  <FolderOpen size={15} />
                  {folderName ? 'Change folder' : 'Choose folder'}
                </button>
                <span style={{ color: 'var(--muted)' }}>{folderName || 'No folder selected'}</span>
              </div>
            ) : (
              <div className="error-line">Direct local folder picking is not supported in this browser.</div>
            )}
          </div>
        )}

        <label className="check-row">
          <input
            type="checkbox"
            checked={encrypted}
            onChange={(e) => setEncrypted(e.currentTarget.checked)}
            disabled={saving}
          />
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {encrypted ? <Lock size={14} /> : <LockOpen size={14} color="var(--warn)" />}
            Encrypt files client-side (default)
          </span>
        </label>

        {lockLocation && (
          <div style={{ color: 'var(--muted)', fontSize: '0.75rem' }}>
            Destination path settings are locked while files are stored on this backend.
          </div>
        )}

        {!encrypted && (
          <div className="warn-line" role="note">
            <LockOpen size={15} style={{ flex: 'none', marginTop: 1 }} />
            <span>
              Unencrypted mode stores readable folders, filenames, and file contents for native browsing on this backend.
            </span>
          </div>
        )}

        <label className="check-row">
          <input
            type="checkbox"
            checked={setAsPrimary}
            onChange={(e) => setSetAsPrimary(e.currentTarget.checked)}
            disabled={saving}
          />
          <span>Set as default upload destination</span>
        </label>

        <label className="check-row">
          <input
            type="checkbox"
            checked={mirror}
            onChange={(e) => setMirror(e.currentTarget.checked)}
            disabled={saving}
          />
          <span>Mirror uploads from other backends here</span>
        </label>

        {testResult && (
          <div className="status-line" data-ok={testResult.ok && testResult.canWrite ? 'true' : 'false'}>
            <span>{testResult.message}</span>
            {testResult.corsHint && <span className="hint">{testResult.corsHint}</span>}
          </div>
        )}

        {error && <div className="error-line">{error}</div>}

        <div className="actions">
          <button
            className="btn"
            type="button"
            disabled={testing || saving}
            onClick={() => void handleTest()}
          >
            <PlugZap size={14} />
            {testing ? 'Testing...' : 'Test connection'}
          </button>
          <button className="btn" type="button" disabled={saving} onClick={handleClose}>
            Cancel
          </button>
          <button className="btn primary" type="submit" disabled={saving}>
            {saving ? 'Saving...' : 'Save'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
