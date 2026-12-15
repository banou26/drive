import type { MouseEvent } from 'react'
import type { Row } from './listing'

import { css } from '@emotion/react'
import { Check, Square, Star } from 'lucide-react'

import IconButton from '../shared/icon-button'
import FileIcon from './file-icon'
import { kindFor } from './kinds'

export type PickMode = 'one' | 'toggle' | 'range'

/** Mouse clicks select, double clicks open. Touch opens immediately unless a selection is in progress. */
export const itemClick = (
  event: MouseEvent, row: Row, selecting: boolean, touch: boolean, pick: (row: Row, how: PickMode) => void, open?: (row: Row) => void,
) => {
  if (event.shiftKey) pick(row, 'range')
  else if (event.ctrlKey || event.metaKey || (touch && selecting)) pick(row, 'toggle')
  else if (touch && open) open(row)
  else pick(row, 'one')
}

const pickStyle = css`
  display: grid;
  flex: none;
  width: 36px;
  height: 38px;
  place-items: center;
  margin: 0 -6px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--muted);
  cursor: pointer;

  > span {
    display: none;
    place-items: center;
    color: var(--accent);
  }

  &:hover > svg, &[aria-checked='true'] > svg {
    display: none;
  }

  &:hover > span, &[aria-checked='true'] > span {
    display: grid;
  }

  &[aria-checked='true'] > span {
    width: 20px;
    height: 20px;
    border-radius: 6px;
    background: var(--accent);
    color: var(--accent-ink);
  }

  @media (hover: none) {
    &:hover[aria-checked='false'] > svg { display: block; }
    &:hover[aria-checked='false'] > span { display: none; }
  }
`

/** A stable hit target so multi-select is possible without modifier keys. */
export const ItemCheck = ({ row, selected, onPick }: {
  row: Row, selected: boolean, onPick: (row: Row, how: PickMode) => void,
}) => (
  <button
    type="button"
    tabIndex={-1}
    css={pickStyle}
    role="checkbox"
    aria-checked={selected}
    aria-label={`Select ${row.node.name}`}
    title={selected ? 'Deselect' : 'Select'}
    onDoubleClick={event => event.stopPropagation()}
    onClick={event => {
      event.stopPropagation()
      onPick(row, event.shiftKey ? 'range' : 'toggle')
    }}
  >
    <FileIcon kind={row.link?.kind === 'album' ? 'album' : kindFor(row)} />
    <span>{selected ? <Check size={16} strokeWidth={3} aria-hidden /> : <Square size={20} aria-hidden />}</span>
  </button>
)

const starStyle = css`
  flex: none;

  &[aria-pressed='true'] {
    background: transparent;
    color: light-dark(#a76000, #ffce60);
  }
`

export const ItemStar = ({ row, onStar }: { row: Row, onStar: (row: Row) => void }) => (
  <IconButton
    css={starStyle}
    icon={Star}
    size={16}
    fill={row.node.starred}
    label={row.node.starred ? 'Unstar' : 'Star'}
    aria-pressed={row.node.starred}
    tabIndex={-1}
    onDoubleClick={event => event.stopPropagation()}
    onClick={event => {
      event.stopPropagation()
      onStar(row)
    }}
  />
)
