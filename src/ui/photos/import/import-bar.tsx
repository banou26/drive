import { css } from '@emotion/react'
import { X } from 'lucide-react'

import Button from '../../shared/button'
import { formatSize } from '../../shared/format'
import IconButton from '../../shared/icon-button'
import { BAR_HEIGHT } from '../photo-bar'

const style = css`
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  height: ${BAR_HEIGHT - 8}px;
  margin: 4px 8px;
  padding: 0 8px;
  border-radius: 24px;
  background: var(--accent-wash);

  span {
    flex: 1;
    font-size: 14px;
    font-variant-numeric: tabular-nums;
  }
`

type Props = {
  count: number
  /** The bytes an import would download. */
  size: number
  disabled: boolean
  onClear: () => void
  onImport: () => void
}

/** Takes the place of the first header row while photos are selected. */
const ImportBar = ({ count, size, disabled, onClear, onImport }: Props) => (
  <div css={style} role="toolbar" aria-label="Selection">
    <IconButton icon={X} label="Clear selection" onClick={onClear} />
    <span aria-live="polite">{size > 0 ? `${count} selected, ${formatSize(size)}` : `${count} selected`}</span>
    <Button kind="primary" disabled={disabled} onClick={onImport}>Import</Button>
  </div>
)

export default ImportBar
