import { css } from '@emotion/react'
import { Download, Share2, X } from 'lucide-react'

import { formatBytes, formatTimestamp, getLocationLabel } from '../drive/tree'
import type { DriveEntry, DriveFileEntry } from '../drive/types'
import { FileIcon } from './file-icon'

const panelStyle = css`
  width: 288px;
  flex: none;
  border-left: 1px solid var(--border);
  background: var(--surface);
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  overflow-y: auto;

  @media (max-width: 960px) {
    position: fixed;
    top: calc(var(--fkn-inset-top, 0px) + 58px);
    right: 0;
    bottom: 0;
    z-index: 45;
    box-shadow: var(--shadow);
  }

  .panel-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;

    .title {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;

      strong {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 0.9375rem;
      }
    }

    button {
      width: 28px;
      height: 28px;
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

  dl {
    margin: 0;
    display: grid;
    gap: 10px;
    font-size: 0.8125rem;

    dt {
      color: var(--muted);
      font-size: 0.75rem;
    }

    dd {
      margin: 2px 0 0;
      overflow-wrap: anywhere;
    }
  }

  .quick-actions {
    display: grid;
    gap: 8px;

    button {
      height: 34px;
      padding: 0 12px;
      border-radius: 7px;
      border: 1px solid var(--border);
      background: var(--control);
      font-size: 0.8125rem;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;

      &:hover {
        background: var(--control-hover);
        border-color: var(--border-strong);
      }
    }
  }
`

export const DetailsPanel = ({
  entry,
  entries,
  onClose,
  onDownload,
  onShare,
}: {
  entry: DriveEntry | null
  entries: Record<string, DriveEntry>
  onClose: () => void
  onDownload: (entry: DriveEntry) => void
  onShare: (file: DriveFileEntry) => void
}) => {
  return (
    <aside css={panelStyle} aria-label="Details">
      <div className="panel-head">
        <div className="title">
          {entry && <FileIcon entry={entry} size={18} />}
          <strong>{entry ? entry.name : 'Details'}</strong>
        </div>
        <button type="button" aria-label="Close details" onClick={onClose}>
          <X size={16} />
        </button>
      </div>

      {!entry ? (
        <div style={{ color: 'var(--muted)', fontSize: '0.875rem' }}>Select a file or folder to inspect its metadata.</div>
      ) : (
        <>
          <dl>
            <div>
              <dt>Type</dt>
              <dd>{entry.kind === 'folder' ? 'Folder' : entry.mime}</dd>
            </div>
            {entry.kind === 'file' && (
              <div>
                <dt>Size</dt>
                <dd>{formatBytes(entry.size)} ({entry.size.toLocaleString('en-US')} B)</dd>
              </div>
            )}
            <div>
              <dt>Location</dt>
              <dd>{getLocationLabel(entries, entry.parentId)}</dd>
            </div>
            <div>
              <dt>Modified</dt>
              <dd>{formatTimestamp(entry.updatedAt)}</dd>
            </div>
            <div>
              <dt>Created</dt>
              <dd>{formatTimestamp(entry.createdAt)}</dd>
            </div>
            {entry.kind === 'file' && (
              <div>
                <dt>Link sharing</dt>
                <dd>{entry.shared ? 'Shared via link' : 'Private'}</dd>
              </div>
            )}
          </dl>

          {entry.trashedAt === undefined && (
            <div className="quick-actions">
              <button type="button" onClick={() => onDownload(entry)}>
                <Download size={14} />
                {entry.kind === 'folder' ? 'Download ZIP' : 'Download'}
              </button>
              {entry.kind === 'file' && (
                <button type="button" onClick={() => onShare(entry)}>
                  <Share2 size={14} />
                  Share
                </button>
              )}
            </div>
          )}
        </>
      )}
    </aside>
  )
}
