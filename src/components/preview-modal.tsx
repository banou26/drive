import { css } from '@emotion/react'
import { ChevronLeft, ChevronRight, Download, Share2, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { downloadDriveFile, isDownloadCancelled } from '../drive/download'
import { useDrive } from '../drive/hooks'
import { isFilePrimaryEncrypted } from '../drive/index-codec'
import { classifyPreview, decodeTextPreview, MAX_IMAGE_PREVIEW_BYTES, sniffRasterMime } from '../drive/preview'
import { formatBytes } from '../drive/tree'
import type { DriveFileEntry } from '../drive/types'
import { FileIcon } from './file-icon'
import { pushLayer, trapFocusInContainer } from './layer-stack'

const backdropStyle = css`
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgba(0, 0, 0, 0.84);
  display: flex;
  flex-direction: column;
  color: #f2f2f2;
`

const barStyle = css`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 56px;
  padding: 0 16px;
  background: rgba(15, 15, 15, 0.88);
  border-bottom: 1px solid rgba(255, 255, 255, 0.12);

  .title {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;

    span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 600;
    }

    small {
      color: #a3a3a3;
      flex: none;
    }
  }

  .actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: none;
  }

  button {
    height: 34px;
    padding: 0 12px;
    border-radius: 7px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: rgba(255, 255, 255, 0.08);
    color: #f2f2f2;
    font-size: 0.875rem;
    font-weight: 600;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;

    &:hover {
      background: rgba(255, 255, 255, 0.16);
    }
  }

  .icon-btn {
    width: 34px;
    padding: 0;
    justify-content: center;
  }
`

const stageStyle = css`
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 64px;

  @media (max-width: 640px) {
    padding: 16px;
  }

  img, video {
    max-width: 100%;
    max-height: 100%;
    border-radius: 6px;
    object-fit: contain;
    background: #000;
  }

  audio {
    width: min(460px, 100%);
  }

  pre {
    width: min(880px, 100%);
    max-height: 100%;
    margin: 0;
    padding: 20px;
    overflow: auto;
    border-radius: 8px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: #141414;
    color: #e8e8e8;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.875rem;
    line-height: 1.55;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .fallback {
    padding: 28px 32px;
    border-radius: 10px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: #171717;
    display: grid;
    justify-items: center;
    gap: 12px;
    text-align: center;
    max-width: 380px;

    .sub {
      color: #a3a3a3;
      font-size: 0.875rem;
    }

    button {
      height: 36px;
      padding: 0 16px;
      border: none;
      border-radius: 8px;
      background: #4c8dff;
      color: #0f0f0f;
      font-weight: 700;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
  }

  .nav-btn {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    width: 40px;
    height: 40px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: rgba(20, 20, 20, 0.8);
    color: #f2f2f2;
    display: grid;
    place-items: center;
    cursor: pointer;

    &:hover {
      background: rgba(48, 48, 48, 0.92);
    }

    &.prev { left: 14px; }
    &.next { right: 14px; }
  }
`

type LoadedPreview =
  | { kind: 'loading' }
  | { kind: 'error', message: string }
  | { kind: 'image', url: string }
  | { kind: 'video', url: string }
  | { kind: 'audio', url: string }
  | { kind: 'text', text: string, truncated: boolean }
  | { kind: 'none' }

export const PreviewModal = ({
  file,
  files,
  onSelect,
  onClose,
  onShare,
}: {
  file: DriveFileEntry
  files: DriveFileEntry[]
  onSelect: (file: DriveFileEntry) => void
  onClose: () => void
  onShare?: (file: DriveFileEntry) => void
}) => {
  const { router } = useDrive()
  const [loaded, setLoaded] = useState<{ id: string, view: LoadedPreview } | null>(null)
  const [dlError, setDlError] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  const state: LoadedPreview = loaded?.id === file.id ? loaded.view : { kind: 'loading' }

  const idx = files.findIndex((f) => f.id === file.id)
  const prevFile = idx > 0 ? files[idx - 1] ?? null : null
  const nextFile = idx >= 0 && idx < files.length - 1 ? files[idx + 1] ?? null : null

  const navRef = useRef({ onSelect, prevFile, nextFile })
  useLayoutEffect(() => {
    onCloseRef.current = onClose
    navRef.current = { onSelect, prevFile, nextFile }
  }, [onClose, onSelect, prevFile, nextFile])

  useLayoutEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null
    const layer = pushLayer(() => onCloseRef.current())
    const el = dialogRef.current
    if (el && !el.contains(document.activeElement)) {
      el.focus({ preventScroll: true })
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (!layer.isTop()) return
      if (event.key === 'Tab') {
        trapFocusInContainer(dialogRef.current, event)
      } else if (event.key === 'ArrowLeft' && navRef.current.prevFile) {
        navRef.current.onSelect(navRef.current.prevFile)
      } else if (event.key === 'ArrowRight' && navRef.current.nextFile) {
        navRef.current.onSelect(navRef.current.nextFile)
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

  useEffect(() => {
    const controller = new AbortController()
    let createdUrl: string | null = null

    void (async () => {
      try {
        const preliminary = classifyPreview(file)
        if (preliminary === 'none' && (!file.mime.startsWith('image/') || file.size > MAX_IMAGE_PREVIEW_BYTES)) {
          setLoaded({ id: file.id, view: { kind: 'none' } })
          return
        }

        const { readable: stored } = await router.readFile(file, { signal: controller.signal })
        if (controller.signal.aborted) return

        const headerLen = Math.min(64, stored.size)
        const header = headerLen > 0 ? new Uint8Array(await stored.slice(0, headerLen).arrayBuffer()) : new Uint8Array(0)
        if (controller.signal.aborted) return

        const kind = classifyPreview({ name: file.name, mime: file.mime, size: stored.size }, header)
        if (kind === 'none') {
          setLoaded({ id: file.id, view: { kind: 'none' } })
          return
        }

        const bytes = new Uint8Array(await stored.arrayBuffer())
        if (controller.signal.aborted) return

        if (kind === 'image') {
          const rasterMime = sniffRasterMime(bytes)
          if (!rasterMime) {
            setLoaded({ id: file.id, view: { kind: 'none' } })
            return
          }
          createdUrl = URL.createObjectURL(new Blob([bytes], { type: rasterMime }))
          setLoaded({ id: file.id, view: { kind: 'image', url: createdUrl } })
          return
        }

        if (kind === 'video' || kind === 'audio') {
          createdUrl = URL.createObjectURL(new Blob([bytes], { type: file.mime }))
          setLoaded({ id: file.id, view: { kind: kind, url: createdUrl } })
          return
        }

        const decoded = decodeTextPreview(bytes)
        setLoaded({ id: file.id, view: { kind: 'text', text: decoded.text, truncated: decoded.truncated } })
      } catch (error) {
        if (controller.signal.aborted) return
        setLoaded({
          id: file.id,
          view: { kind: 'error', message: error instanceof Error ? error.message : 'Unable to preview file' },
        })
      }
    })()

    return () => {
      controller.abort()
      if (createdUrl) URL.revokeObjectURL(createdUrl)
    }
  }, [router, file])

  const handleDownload = () => {
    setDlError(null)
    void downloadDriveFile((f, o) => router.readFile(f, o).then((r) => r.readable), file).catch((err) => {
      if (!isDownloadCancelled(err)) setDlError(err instanceof Error ? err.message : 'Download failed')
    })
  }

  return (
    <div ref={dialogRef} tabIndex={-1} css={backdropStyle} role="dialog" aria-modal="true" aria-label={`Preview ${file.name}`}>
      <div css={barStyle}>
        <div className="title">
          <FileIcon entry={file} size={18} />
          <span>{file.name}</span>
          <small>{formatBytes(file.size)}</small>
        </div>
        <div className="actions">
          {onShare && (
            <button type="button" onClick={() => onShare(file)}>
              <Share2 size={15} />
              Share
            </button>
          )}
          <button type="button" onClick={handleDownload}>
            <Download size={15} />
            Download
          </button>
          <button className="icon-btn" type="button" aria-label="Close preview" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
      </div>

      <div css={stageStyle} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
        {prevFile && (
          <button className="nav-btn prev" type="button" aria-label="Previous file" onClick={() => onSelect(prevFile)}>
            <ChevronLeft size={20} />
          </button>
        )}

        {state.kind === 'loading' && (
          <div className="fallback">{isFilePrimaryEncrypted(file) ? 'Decrypting preview...' : 'Loading preview...'}</div>
        )}
        {state.kind === 'error' && <div className="fallback">{state.message}</div>}
        {state.kind === 'image' && <img src={state.url} alt={file.name} />}
        {state.kind === 'video' && <video src={state.url} controls />}
        {state.kind === 'audio' && <audio src={state.url} controls />}
        {state.kind === 'text' && (
          <pre>
            {state.text}
            {state.truncated ? '\n\n[Preview truncated at 2 MB]' : ''}
          </pre>
        )}
        {state.kind === 'none' && (
          <div className="fallback">
            <FileIcon entry={file} size={36} />
            <strong>{file.name}</strong>
            <div className="sub">{file.mime} · {formatBytes(file.size)}</div>
            {dlError && <div className="sub">{dlError}</div>}
            <button type="button" onClick={handleDownload}>
              <Download size={16} />
              Download
            </button>
          </div>
        )}

        {nextFile && (
          <button className="nav-btn next" type="button" aria-label="Next file" onClick={() => onSelect(nextFile)}>
            <ChevronRight size={20} />
          </button>
        )}
      </div>
    </div>
  )
}
