import { css } from '@emotion/react'
import { Clock3, Star } from 'lucide-react'
import { Link, useLocation, useSearch } from 'wouter'

import { site, SITE_NAME } from '../../site'
import { useQuota } from '../context'
import { filterOf } from '../files/filter'
import { railOf, screenOf, sectionAt } from '../sections'
import { formatSize } from '../shared/format'
import Meter from '../shared/meter'
import { COVER } from '../theme'
import { NARROW } from './top-bar-style'
import UploadMenu from './upload-menu'

const style = css`
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 0 14px 18px;
  overflow-y: auto;

  ul {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li[data-separate] {
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--border);
  }
`

const nameStyle = css`
  display: flex;
  flex: none;
  align-items: center;
  gap: 11px;
  height: calc(68px + ${COVER});
  padding: ${COVER} 10px 0;
  font-size: 23px;
  font-weight: 500;
  letter-spacing: -0.6px;

  img {
    width: 32px;
    height: 32px;
    border-radius: 8px;
  }
`

const linkStyle = css`
  display: flex;
  align-items: center;
  gap: 16px;
  height: 40px;
  padding: 0 17px;
  border-radius: 24px;
  font-size: 14px;
  transition: background 120ms;

  ${NARROW} {
    height: 46px;
  }

  svg {
    color: var(--muted);
  }

  &:hover {
    background: var(--hover-wash);
  }

  &[aria-current='page'] {
    background: var(--selected);
    font-weight: 600;

    svg {
      color: var(--accent);
    }
  }
`

const meterStyle = css`
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 4px 17px 16px;
  color: var(--muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;

  &:hover {
    color: var(--text);
  }
`

const privacyStyle = css`
  align-self: flex-start;
  margin-top: auto;
  padding: 12px 17px 0;
  color: var(--muted);
  font-size: 13px;

  &:hover {
    color: var(--text);
    text-decoration: underline;
  }
`

const shortcuts = [
  { key: 'recent', label: 'Recent', icon: Clock3 },
  { key: 'starred', label: 'Starred', icon: Star },
] as const

/** The phone drawer has navigation only. Creation stays in the header there. */
const Rail = ({ onNewFolder }: { onNewFolder?: () => void }) => {
  const [location] = useLocation()
  const params = new URLSearchParams(useSearch())
  const quota = useQuota()
  const section = sectionAt(site, location)
  const filter = filterOf(params.get('filter'))
  const active = section === 'files' && !params.get('q') && filter !== 'all' ? filter : section
  const provider = section === 'files' ? params.get('provider') : null

  return (
    <nav css={style} aria-label="Sections">
      <div css={nameStyle}>
        <img src={`/${site}.svg`} alt="" />
        {SITE_NAME[site]}
      </div>
      {onNewFolder ? <UploadMenu onNewFolder={onNewFolder} /> : null}
      <ul>
        {railOf(site).map((key, index) => {
          const { label, path, icon: Icon } = screenOf(key)
          return (
            <li key={key} data-separate={(index > 0 && (key === 'files' || key === 'photos' || key === 'storage')) || undefined}>
              <Link href={path} css={linkStyle} aria-current={active === key ? 'page' : undefined}>
                <Icon size={19} aria-hidden />
                {label}
              </Link>
              {key === 'files' ? shortcuts.map(({ key, label, icon: Shortcut }) => (
                <Link
                  key={key}
                  href={`/files?filter=${key}${provider ? `&provider=${encodeURIComponent(provider)}` : ''}`}
                  css={linkStyle}
                  aria-current={active === key ? 'page' : undefined}
                >
                  <Shortcut size={19} aria-hidden />
                  {label}
                </Link>
              )) : null}
            </li>
          )
        })}
      </ul>
      {quota ? (
        <Link href="/storage" css={meterStyle}>
          <Meter used={quota.usedBytes} limit={quota.limitBytes} label="Storage used" />
          <span>{`${formatSize(quota.usedBytes)} of ${formatSize(quota.limitBytes)}`}</span>
        </Link>
      ) : null}
      <Link href="/privacy" css={privacyStyle}>Privacy</Link>
    </nav>
  )
}

export default Rail
