import { css } from '@emotion/react'
import { PoweredByFkn } from '@fkn/lib/react'
import { Download, Flag, Folder, Monitor, Moon, Sun } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useLocation } from 'wouter'

import { downloadStoredObject, isDownloadCancelled } from '../drive/download'
import { useDrive } from '../drive/hooks'
import { classifyPreview, decodeTextPreview, sniffRasterMime } from '../drive/preview'
import { buildReportMailto, parseShareLink } from '../drive/share-codec'
import { formatBytes, guessMimeFromName } from '../drive/tree'
import type { ThemePreference } from '../theme'
import { FileIcon } from '../components/file-icon'

const pageStyle = css`
  min-height: 100%;
  display: flex;
  flex-direction: column;
`

const headerStyle = css`
  height: 58px;
  padding: 0 18px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;

  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    font-weight: 700;
    font-size: 1.0625rem;
  }

  .right {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .btn-link, .icon-btn {
    height: 36px;
    padding: 0 12px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--control);
    font-size: 0.875rem;
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;

    &:hover {
      background: var(--control-hover);
      border-color: var(--border-strong);
    }
  }

  .icon-btn {
    width: 36px;
    padding: 0;
    justify-content: center;
  }
`

const mainStyle = css`
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 28px 16px;
  gap: 18px;
`

const cardStyle = css`
  width: min(640px, 100%);
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  padding: 24px;
  display: grid;
  gap: 16px;

  .file-head {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;

    h1 {
      margin: 0;
      font-size: 1.125rem;
      overflow-wrap: anywhere;
    }

    .meta {
      color: var(--muted);
      font-size: 0.875rem;
    }
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
  }

  .primary {
    height: 40px;
    padding: 0 18px;
    border: none;
    border-radius: 8px;
    background: var(--accent);
    color: var(--accent-ink);
    font-size: 0.9375rem;
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;

    &:hover:not(:disabled) {
      background: var(--accent-hover);
    }
  }

  .report {
    height: 40px;
    padding: 0 14px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--control);
    color: var(--muted);
    font-size: 0.875rem;
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    gap: 6px;

    &:hover {
      background: var(--control-hover);
      color: var(--text);
    }
  }

  .preview-box {
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--sunken);
    padding: 12px;
    display: flex;
    justify-content: center;

    img {
      max-width: 100%;
      max-height: 420px;
      object-fit: contain;
    }

    pre {
      width: 100%;
      max-height: 360px;
      margin: 0;
      overflow: auto;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.8125rem;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
  }

  .err {
    color: var(--danger);
    font-size: 0.875rem;
  }
`

type ShareState =
  | { status: 'loading' }
  | { status: 'error', message: string }
  | {
      status: 'ready'
      name: string
      size: number
      objectUrl: string
      key: string
      imageUrl?: string
      textPreview?: string
      truncated?: boolean
    }

export const SharePage = ({
  themePref,
  onCycleTheme,
}: {
  themePref: ThemePreference
  onCycleTheme: () => void
}) => {
  const { backend } = useDrive()
  const [locationPath] = useLocation()
  const [hash, setHash] = useState(() => window.location.hash)
  const shareKey = `${locationPath}${hash}`
  const [loaded, setLoaded] = useState<{ key: string, state: ShareState } | null>(null)
  const [dlError, setDlError] = useState<string | null>(null)
  const [downloading, setDownloading] = useState(false)
  const state: ShareState = loaded?.key === shareKey ? loaded.state : { status: 'loading' }

  useEffect(() => {
    const onHashChange = () => setHash(window.location.hash)
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  useEffect(() => {
    const parsed = parseShareLink(locationPath, hash)
    if (!parsed) {
      void Promise.resolve().then(() => {
        setLoaded({ key: shareKey, state: { status: 'error', message: 'Invalid share link.' } })
      })
      return
    }

    const controller = new AbortController()
    let imageUrl: string | null = null
    const fileName = parsed.name ?? 'Shared file'
    const mime = guessMimeFromName(fileName)

    void (async () => {
      try {
        const stored = await backend.getObject(parsed.objectUrl, parsed.key, { signal: controller.signal })
        if (controller.signal.aborted) return

        const headerLen = Math.min(64, stored.size)
        const header = headerLen > 0 ? new Uint8Array(await stored.slice(0, headerLen).arrayBuffer()) : new Uint8Array(0)
        if (controller.signal.aborted) return

        const kind = classifyPreview({ name: fileName, mime, size: stored.size }, header)
        let textPreview: string | undefined
        let truncated: boolean | undefined

        if (kind === 'image') {
          const bytes = new Uint8Array(await stored.arrayBuffer())
          if (controller.signal.aborted) return
          const rasterMime = sniffRasterMime(bytes)
          if (rasterMime) {
            imageUrl = URL.createObjectURL(new Blob([bytes], { type: rasterMime }))
          }
        } else if (kind === 'text') {
          const bytes = new Uint8Array(await stored.arrayBuffer())
          if (controller.signal.aborted) return
          const decoded = decodeTextPreview(bytes)
          textPreview = decoded.text
          truncated = decoded.truncated
        }

        setLoaded({
          key: shareKey,
          state: {
            status: 'ready',
            name: fileName,
            size: stored.size,
            objectUrl: parsed.objectUrl,
            key: parsed.key,
            imageUrl: imageUrl ?? undefined,
            textPreview,
            truncated,
          },
        })
      } catch (error) {
        if (controller.signal.aborted) return
        const code = (error as { code?: string } | null)?.code
        const message = code === 'not-found'
          ? 'This file is no longer available.'
          : code === 'integrity'
            ? 'This share key cannot open the file.'
            : error instanceof Error ? error.message : 'Unable to open shared file.'
        setLoaded({ key: shareKey, state: { status: 'error', message } })
      }
    })()

    return () => {
      controller.abort()
      if (imageUrl) URL.revokeObjectURL(imageUrl)
    }
  }, [backend, locationPath, hash, shareKey])

  const handleDownload = () => {
    if (state.status !== 'ready') return
    setDlError(null)
    setDownloading(true)
    void downloadStoredObject(backend, {
      url: state.objectUrl,
      key: state.key,
      name: state.name,
      size: state.size,
    })
      .catch((err) => {
        if (!isDownloadCancelled(err)) setDlError(err instanceof Error ? err.message : 'Download failed')
      })
      .finally(() => setDownloading(false))
  }

  return (
    <div css={pageStyle}>
      <header css={headerStyle}>
        <div className="brand">
          <Link href="/" style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Folder size={20} />
            <span>Drive</span>
          </Link>
          <PoweredByFkn />
        </div>
        <div className="right">
          <button className="icon-btn" type="button" aria-label={`Theme: ${themePref}`} onClick={onCycleTheme}>
            {themePref === 'dark' ? <Moon size={16} /> : themePref === 'light' ? <Sun size={16} /> : <Monitor size={16} />}
          </button>
          <Link className="btn-link" href="/">Open Drive</Link>
        </div>
      </header>

      <main css={mainStyle}>
        <div css={cardStyle}>
          {state.status === 'loading' && <div>Opening shared file...</div>}
          {state.status === 'error' && <div className="err">{state.message}</div>}
          {state.status === 'ready' && (
            <>
              <div className="file-head">
                <FileIcon entry={{ kind: 'file', name: state.name, mime: guessMimeFromName(state.name) }} size={26} />
                <div>
                  <h1>{state.name}</h1>
                  <div className="meta">{formatBytes(state.size)}</div>
                </div>
              </div>

              {state.imageUrl && (
                <div className="preview-box">
                  <img src={state.imageUrl} alt={state.name} />
                </div>
              )}
              {state.textPreview !== undefined && (
                <div className="preview-box">
                  <pre>
                    {state.textPreview}
                    {state.truncated ? '\n\n[Preview truncated at 2 MB]' : ''}
                  </pre>
                </div>
              )}

              <div className="actions">
                <button className="primary" type="button" disabled={downloading} onClick={handleDownload}>
                  <Download size={16} />
                  {downloading ? 'Downloading...' : 'Download'}
                </button>
                <a className="report" href={buildReportMailto(state.objectUrl)}>
                  <Flag size={14} />
                  Report file
                </a>
              </div>
              {dlError && <div className="err">{dlError}</div>}
            </>
          )}
        </div>
      </main>
    </div>
  )
}
