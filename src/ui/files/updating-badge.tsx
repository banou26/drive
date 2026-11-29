import type { UpdatingFile } from './updating'

import { css } from '@emotion/react'
import { Loader2 } from 'lucide-react'

import { spinStyle } from './list-style'

const inlineStyle = css`
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
  height: 18px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--accent-wash);
  color: var(--accent);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
`

const metaStyle = css`
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 3px;
  color: var(--accent);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
`

/** Compact spinner and label shown inside a List row or Grid card while replicas update. */
const UpdatingBadge = ({ updating, variant }: { updating: UpdatingFile, variant: 'inline' | 'meta' }) => (
  <span
    css={variant === 'inline' ? inlineStyle : metaStyle}
    data-updating="true"
    title={`Updating ${updating.providerName}`}
  >
    <Loader2 size={variant === 'inline' ? 12 : 11} css={spinStyle} aria-hidden />
    <span>Updating</span>
  </span>
)

export default UpdatingBadge
