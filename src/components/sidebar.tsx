import { css } from '@emotion/react'
import { Clock, Database, FolderPlus, FolderUp, HardDrive, Lock, LockOpen, Plus, Star, Trash2, Upload } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'wouter'

import { useDriveSnapshot } from '../drive/hooks'
import { countStoredObjects, formatBytes } from '../drive/tree'
import { FKN_BACKEND_ID, type DriveView } from '../drive/types'
import { pushLayer } from './layer-stack'

const sidebarStyle = css`
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: 236px;
  flex: none;
  padding: 16px 12px;
  border-right: 1px solid var(--border);
  background: var(--surface);
  overflow-y: auto;

  @media (max-width: 820px) {
    position: fixed;
    top: calc(var(--fkn-inset-top, 0px) + 58px);
    bottom: 0;
    left: 0;
    z-index: 45;
    transform: translateX(-100%);
    transition: transform 160ms ease;
    box-shadow: var(--shadow);

    &[data-open='true'] {
      transform: translateX(0);
    }
  }
`

const newWrapStyle = css`
  position: relative;
`

const newButtonStyle = css`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  height: 40px;
  padding: 0 14px;
  border: none;
  border-radius: 8px;
  background: var(--accent);
  color: var(--accent-ink);
  font-size: 0.9375rem;
  font-weight: 600;
  cursor: pointer;

  &:hover:not(:disabled) {
    background: var(--accent-hover);
  }

  &:disabled {
    opacity: 0.5;
    cursor: default;
  }
`

const newMenuStyle = css`
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  right: 0;
  z-index: 50;
  padding: 6px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--elevated);
  box-shadow: var(--shadow);
  display: grid;
  gap: 2px;

  button {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 8px 10px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--text);
    font-size: 0.875rem;
    text-align: left;
    cursor: pointer;

    &:hover {
      background: var(--control);
    }
  }
`

const navStyle = css`
  display: grid;
  gap: 4px;

  a {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 36px;
    padding: 0 12px;
    border-radius: 8px;
    font-size: 0.875rem;
    font-weight: 500;
    color: var(--muted);

    &:hover {
      background: var(--hover-wash);
      color: var(--text);
    }

    &[data-active='true'] {
      background: var(--accent-wash);
      color: var(--text);
      font-weight: 600;
    }
  }
`

const quotaBoxStyle = css`
  margin-top: auto;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--sunken);
  display: grid;
  gap: 8px;
  font-size: 0.8125rem;

  .track {
    width: 100%;
    height: 6px;
    border-radius: 999px;
    background: var(--control);
    overflow: hidden;
  }

  .fill {
    height: 100%;
    border-radius: 999px;
    background: var(--accent);
    transition: width 160ms ease;
  }

  .fill.warn {
    background: var(--warn);
  }

  .fill.danger {
    background: var(--danger);
  }

  .meta {
    color: var(--muted);
    font-size: 0.75rem;
  }

  .action-btn {
    padding: 6px 8px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--control);
    font-size: 0.75rem;
    font-weight: 600;
    cursor: pointer;
    text-align: center;

    &:hover {
      background: var(--control-hover);
      border-color: var(--border-strong);
    }
  }
`

const backdropStyle = css`
  display: none;
  @media (max-width: 820px) {
    display: block;
    position: fixed;
    inset: 0;
    z-index: 40;
    background: rgba(0, 0, 0, 0.45);
  }
`

export type SidebarProps = {
  view: DriveView
  mobileOpen: boolean
  onCloseMobile: () => void
  onNewFolder: () => void
  onPickFiles: () => void
  onPickFolder: () => void
  onOpenOrphans: () => void
}

const NAV_ITEMS: Array<{ view: DriveView, href: string, label: string, Icon: typeof HardDrive }> = [
  { view: 'my-drive', href: '/', label: 'My Drive', Icon: HardDrive },
  { view: 'recent', href: '/recent', label: 'Recent', Icon: Clock },
  { view: 'starred', href: '/starred', label: 'Starred', Icon: Star },
  { view: 'trash', href: '/trash', label: 'Trash', Icon: Trash2 },
  { view: 'storage', href: '/storage', label: 'Storage', Icon: Database },
]

export const Sidebar = ({
  view,
  mobileOpen,
  onCloseMobile,
  onNewFolder,
  onPickFiles,
  onPickFolder,
  onOpenOrphans,
}: SidebarProps) => {
  const { status, quota, index, orphans, backendsConfig } = useDriveSnapshot()
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const ready = status === 'ready'
  const activeExt = backendsConfig.defaultBackendId === FKN_BACKEND_ID
    ? null
    : backendsConfig.backends.find((b) => b.id === backendsConfig.defaultBackendId) ?? null
  const activeName = activeExt ? activeExt.name : 'FKN Storage'
  const activeEncrypted = activeExt ? activeExt.encrypted : true

  useLayoutEffect(() => {
    if (!menuOpen) return
    const layer = pushLayer(() => setMenuOpen(false))
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      layer.remove()
    }
  }, [menuOpen])

  const used = quota?.usedBytes ?? 0
  const limit = quota?.limitBytes ?? 1_000_000_000
  const pct = limit > 0 ? Math.min(100, (used / limit) * 100) : 0
  const fillClass = pct >= 95 ? 'fill danger' : pct >= 80 ? 'fill warn' : 'fill'
  const objects = countStoredObjects(index)

  return (
    <>
      {mobileOpen && <div css={backdropStyle} onClick={onCloseMobile} aria-hidden="true" />}
      <aside css={sidebarStyle} data-open={mobileOpen ? 'true' : 'false'} aria-label="Drive navigation">
        <div css={newWrapStyle} ref={menuRef}>
          <button
            css={newButtonStyle}
            type="button"
            disabled={!ready}
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            onClick={() => setMenuOpen((v) => !v)}
          >
            <Plus size={18} />
            New
          </button>
          {menuOpen && (
            <div css={newMenuStyle} role="menu">
              <button
                type="button"
                role="menuitem"
                onClick={() => { setMenuOpen(false); onCloseMobile(); onNewFolder() }}
              >
                <FolderPlus size={16} />
                New folder
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => { setMenuOpen(false); onCloseMobile(); onPickFiles() }}
              >
                <Upload size={16} />
                Upload files
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => { setMenuOpen(false); onCloseMobile(); onPickFolder() }}
              >
                <FolderUp size={16} />
                Upload folder
              </button>
            </div>
          )}
        </div>

        <nav css={navStyle}>
          {NAV_ITEMS.map(({ view: itemView, href, label, Icon }) => (
            <Link key={itemView} href={href} data-active={view === itemView ? 'true' : undefined} onClick={onCloseMobile}>
              <Icon size={17} />
              <span>{label}</span>
            </Link>
          ))}
        </nav>

        <div style={{ marginTop: 'auto', display: 'grid', gap: 10 }}>
          {quota && (
            <div css={quotaBoxStyle} style={{ marginTop: 0 }}>
              <Link
                href="/storage"
                onClick={onCloseMobile}
                style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.75rem', fontWeight: 600 }}
              >
                {activeEncrypted ? <Lock size={12} color="var(--ok)" /> : <LockOpen size={12} color="var(--warn)" />}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  Upload: {activeName}
                </span>
              </Link>
              <div>
                <strong>{formatBytes(used)}</strong> of {formatBytes(limit)}
              </div>
              <div className="track" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
                <div className={fillClass} style={{ width: `${pct}%` }} />
              </div>
              <div className="meta">{objects.toLocaleString('en-US')} / 10,000 objects</div>
              {ready && (
                <button className="action-btn" type="button" onClick={onOpenOrphans}>
                  {orphans.length > 0 ? `Clean up ${orphans.length} unused` : 'Check unused files'}
                </button>
              )}
            </div>
          )}
          <Link href="/privacy" onClick={onCloseMobile} style={{ padding: '0 12px', fontSize: '0.75rem', color: 'var(--muted)' }}>
            Privacy &amp; storage
          </Link>
        </div>
      </aside>
    </>
  )
}
