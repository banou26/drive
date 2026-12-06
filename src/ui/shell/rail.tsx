import { css } from '@emotion/react'
import { Link, useLocation } from 'wouter'

import { site, SITE_NAME } from '../../site'
import { useQuota } from '../context'
import { railOf, screenOf, sectionAt } from '../sections'
import { formatSize } from '../shared/format'
import Meter from '../shared/meter'
import { COVER } from '../theme'

const style = css`
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 0 12px 16px;
  overflow-y: auto;

  ul {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
`

const nameStyle = css`
  display: flex;
  align-items: center;
  height: calc(56px + ${COVER});
  padding: ${COVER} 8px 0;
  font-size: 16px;
  font-weight: 600;
`

const linkStyle = css`
  display: flex;
  align-items: center;
  gap: 10px;
  height: 36px;
  padding: 0 10px;
  border-radius: 6px;
  font-size: 14px;
  transition: background 120ms;

  &:hover {
    background: var(--hover-wash);
  }

  &[aria-current='page'] {
    background: var(--accent-wash);
    color: var(--accent);
    font-weight: 500;
  }
`

const footStyle = css`
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: auto;
  padding: 0 8px;
`

const meterStyle = css`
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 0;
  color: var(--muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;

  &:hover {
    color: var(--text);
  }
`

const smallStyle = css`
  color: var(--muted);
  font-size: 13px;

  &:hover {
    color: var(--text);
    text-decoration: underline;
  }
`

const Rail = () => {
  const [location] = useLocation()
  const quota = useQuota()
  const active = sectionAt(site, location)
  return (
    <nav css={style} aria-label="Sections">
      <div css={nameStyle}>{SITE_NAME[site]}</div>
      <ul>
        {railOf(site).map(section => {
          const { label, path, icon: Icon } = screenOf(section)
          return (
            <li key={section}>
              <Link href={path} css={linkStyle} aria-current={active === section ? 'page' : undefined}>
                <Icon size={16} aria-hidden />
                {label}
              </Link>
            </li>
          )
        })}
      </ul>
      <div css={footStyle}>
        {quota ? (
          <Link href="/storage" css={meterStyle}>
            <Meter used={quota.usedBytes} limit={quota.limitBytes} label="Storage used" />
            <span>{`${formatSize(quota.usedBytes)} of ${formatSize(quota.limitBytes)}`}</span>
          </Link>
        ) : null}
        <Link href="/privacy" css={smallStyle}>Privacy</Link>
      </div>
    </nav>
  )
}

export default Rail
