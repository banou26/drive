import { css } from '@emotion/react'
import { Check, ChevronDown, ChevronUp, RotateCw, X } from 'lucide-react'
import { useState } from 'react'

import { useDrive, useUploadSnapshot } from '../drive/hooks'
import { formatBytes } from '../drive/tree'

const trayStyle = css`
  position: fixed;
  right: 18px;
  bottom: 18px;
  z-index: 65;
  width: min(360px, calc(100vw - 24px));
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--elevated);
  box-shadow: var(--shadow);
  overflow: hidden;

  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 12px;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    font-size: 0.875rem;
    font-weight: 600;
  }

  .head-actions {
    display: flex;
    gap: 4px;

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

  .banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 12px;
    background: var(--danger-wash);
    color: var(--text);
    font-size: 0.8125rem;
    border-bottom: 1px solid var(--border);

    button {
      padding: 4px 10px;
      border-radius: 6px;
      border: 1px solid var(--border-strong);
      background: var(--control);
      font-size: 0.75rem;
      font-weight: 600;
      cursor: pointer;
    }
  }

  .list {
    max-height: 240px;
    overflow-y: auto;
    padding: 6px;
    display: grid;
    gap: 4px;
  }

  .item {
    display: grid;
    gap: 4px;
    padding: 7px 8px;
    border-radius: 6px;
    font-size: 0.8125rem;

    &:hover {
      background: var(--hover-wash);
    }
  }

  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
  }

  .meta {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
    color: var(--muted);
    font-size: 0.75rem;

    button {
      width: 22px;
      height: 22px;
      display: grid;
      place-items: center;
      border: none;
      border-radius: 4px;
      background: transparent;
      color: var(--muted);
      cursor: pointer;

      &:hover {
        background: var(--control);
        color: var(--text);
      }
    }
  }

  .bar {
    height: 4px;
    border-radius: 999px;
    background: var(--control);
    overflow: hidden;

    div {
      height: 100%;
      background: var(--accent);
    }
  }

  .err {
    color: var(--danger);
    font-size: 0.75rem;
  }
`

export const UploadTray = () => {
  const { queue } = useDrive()
  const { items, pausedReason } = useUploadSnapshot()
  const [collapsed, setCollapsed] = useState(false)

  if (items.length === 0) return null

  const active = items.filter(
    (i) => i.status === 'queued' || i.status === 'uploading' || i.status === 'committing' || i.status === 'mirroring',
  ).length
  const done = items.filter((i) => i.status === 'done').length
  const title = active > 0
    ? `Uploading ${active} ${active === 1 ? 'item' : 'items'}`
    : `${done} of ${items.length} uploaded`

  const pauseLabel = pausedReason === 'rate-limit'
    ? 'Hourly upload limit reached.'
    : pausedReason === 'object-cap'
      ? '10,000 object limit reached.'
      : pausedReason === 'quota'
        ? 'Storage quota full.'
        : null

  return (
    <section css={trayStyle} aria-label="Upload progress">
      <div className="head">
        <span>{title}</span>
        <div className="head-actions">
          <button type="button" aria-label={collapsed ? 'Expand uploads' : 'Collapse uploads'} onClick={() => setCollapsed((v) => !v)}>
            {collapsed ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </button>
          {active === 0 && (
            <button type="button" aria-label="Clear upload list" onClick={() => queue.clearFinished()}>
              <X size={16} />
            </button>
          )}
        </div>
      </div>

      {!collapsed && (
        <>
          {pauseLabel && (
            <div className="banner">
              <span>{pauseLabel}</span>
              <button type="button" onClick={() => queue.resume()}>Resume</button>
            </div>
          )}
          <div className="list">
            {items.map((item) => {
              const pct = item.size > 0 ? Math.min(100, Math.round((item.loaded / item.size) * 100)) : 100
              return (
                <div className="item" key={item.id}>
                  <div className="row">
                    <span className="name" title={item.name}>{item.name}</span>
                    <span className="meta">
                      {item.status === 'done' ? (
                        <Check size={14} color="var(--ok)" />
                      ) : item.status === 'queued' || item.status === 'uploading' ? (
                        <>
                          <span>{item.status === 'uploading' ? `${pct}%` : 'Queued'}</span>
                          <button type="button" aria-label={`Cancel ${item.name}`} onClick={() => queue.cancelItem(item.id)}>
                            <X size={13} />
                          </button>
                        </>
                      ) : item.status === 'committing' ? (
                        <span>Saving...</span>
                      ) : item.status === 'mirroring' ? (
                        <span>Mirroring...</span>
                      ) : (
                        <>
                          <span>{item.status === 'cancelled' ? 'Cancelled' : 'Failed'}</span>
                          <button type="button" aria-label={`Retry ${item.name}`} onClick={() => queue.retryItem(item.id)}>
                            <RotateCw size={13} />
                          </button>
                        </>
                      )}
                    </span>
                  </div>
                  {(item.status === 'uploading' || item.status === 'committing' || item.status === 'mirroring') && (
                    <div className="bar">
                      <div style={{ width: `${pct}%` }} />
                    </div>
                  )}
                  {item.status === 'error' && item.error && <div className="err">{item.error}</div>}
                  {item.status !== 'error' && item.status !== 'uploading' && (
                    <div className="meta">{formatBytes(item.size)}</div>
                  )}
                </div>
              )
            })}
          </div>
        </>
      )}
    </section>
  )
}
