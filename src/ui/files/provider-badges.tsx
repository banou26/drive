import type { ProviderInfo } from '../../domain/providers'

import { css } from '@emotion/react'

const inlineWrapStyle = css`
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
  margin-left: 2px;
`

const inlineTagStyle = css`
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--sunken);
  color: var(--muted);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
`

const overlayWrapStyle = css`
  position: absolute;
  right: 6px;
  bottom: 6px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: calc(100% - 12px);
  pointer-events: none;
`

const overlayTagStyle = css`
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 5px;
  border: 1px solid var(--border-strong);
  border-radius: 4px;
  background: var(--elevated);
  color: var(--text);
  font-size: 10px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
`

type Props = {
  badges?: readonly ProviderInfo[]
  variant?: 'inline' | 'overlay'
}

/** Compact provider tags (`fkn`, `gdrive`, `onedrive`, `s3`, ...) shown on grid icons and list rows. */
const ProviderBadges = ({ badges, variant = 'inline' }: Props) => {
  if (!badges || badges.length === 0) return null
  const limit = variant === 'overlay' ? 2 : 3
  const shown = badges.slice(0, limit)
  const extra = badges.length - shown.length
  const fullNames = badges.map(badge => badge.name).join(', ')
  const tagStyle = variant === 'overlay' ? overlayTagStyle : inlineTagStyle

  return (
    <span
      css={variant === 'overlay' ? overlayWrapStyle : inlineWrapStyle}
      data-wide={variant === 'inline' ? true : undefined}
      title={fullNames}
    >
      {shown.map(badge => (
        <span key={badge.id} css={tagStyle} data-provider-tag={badge.tag}>
          {badge.tag}
        </span>
      ))}
      {extra > 0 ? <span css={tagStyle}>{`+${extra}`}</span> : null}
    </span>
  )
}

export default ProviderBadges
