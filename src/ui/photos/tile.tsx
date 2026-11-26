import type { MouseEvent } from 'react'
import type { Content, FileNode } from '../../domain/types'
import type { Tile as Box } from './layout'

import { css } from '@emotion/react'
import { Film, Star } from 'lucide-react'
import { memo } from 'react'

import Check from './check'
import { durationText } from './labels'
import { useThumb } from './use-thumb'

export type GridItem = { node: FileNode, content: Content }

const style = css`
  position: absolute;
  top: 0;
  height: 100%;
  cursor: pointer;
  user-select: none;

  .check {
    position: absolute;
    top: 8px;
    left: 8px;
    opacity: 0;
  }

  &:hover .check, &[data-active] .check, [data-selecting] & .check {
    opacity: 1;
  }

  [role='grid']:focus-visible &[data-active] {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
`

const frameStyle = css`
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  color: var(--muted);
  transition: inset 120ms;

  img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  [aria-selected='true'] > & {
    inset: 8px;
    outline: 2px solid var(--accent);
  }
`

const cornerStyle = css`
  position: absolute;
  bottom: 6px;
  display: flex;
  color: var(--on-photo);
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  line-height: 1;
`

type Props = {
  item: GridItem
  index: number
  box: Box
  selected: boolean
  active: boolean
  onPick: (index: number, how: 'open' | 'toggle' | 'range', event: MouseEvent) => void
}

const Tile = ({ item, index, box, selected, active, onPick }: Props) => {
  const { node, content } = item
  const media = content.media
  const url = useThumb(content.thumbs?.grid)
  const video = media?.kind === 'video'
  return (
    <div
      role="gridcell"
      id={`tile-${node.id}`}
      aria-label={node.name}
      aria-selected={selected}
      data-active={active || undefined}
      css={style}
      style={{ left: box.left, width: box.width }}
      onClick={event => onPick(index, event.shiftKey ? 'range' : 'open', event)}
    >
      <div css={frameStyle} style={{ background: content.thumbs?.tint ?? 'var(--control)' }}>
        {url ? <img src={url} alt="" draggable={false} /> : video && !content.thumbs ? <Film size={20} aria-hidden /> : null}
        {video && media.durationMs !== undefined ? <span css={cornerStyle} style={{ right: 8 }}>{durationText(media.durationMs)}</span> : null}
        {node.starred ? <span css={cornerStyle} style={{ left: 8 }}><Star size={14} fill="currentColor" aria-label="Favorite" /></span> : null}
      </div>
      <Check
        className="check"
        label={`Select ${node.name}`}
        checked={selected}
        onToggle={event => onPick(index, event.shiftKey ? 'range' : 'toggle', event)}
      />
    </div>
  )
}

export default memo(Tile)
