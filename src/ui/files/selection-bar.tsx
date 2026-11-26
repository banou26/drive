import type { SerializedStyles } from '@emotion/react'
import type { ReactNode } from 'react'

import { css } from '@emotion/react'
import { X } from 'lucide-react'

import IconButton from '../shared/icon-button'
import { toolbarStyle } from './toolbar'

const countStyle = css`
  margin-right: 8px;
  font-size: 14px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
`

const actionsStyle = css`
  display: flex;
  gap: 4px;
  min-width: 0;
  overflow-x: auto;
`

/** Takes the place of the toolbar while rows are selected. */
type Props = { count: number, onClear: () => void, extra?: SerializedStyles, children: ReactNode }

const SelectionBar = ({ count, onClear, extra, children }: Props) => (
  <div css={[toolbarStyle, extra]} role="toolbar" aria-label="Selection">
    <span css={countStyle}>{`${count} selected`}</span>
    <div css={actionsStyle}>{children}</div>
    <span css={{ marginLeft: 'auto' }}>
      <IconButton icon={X} label="Clear selection" onClick={onClear} />
    </span>
  </div>
)

export default SelectionBar
