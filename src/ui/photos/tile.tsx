import type { MouseEvent } from 'react'
import type { Content, FileNode, Id, Media } from '../../domain/types'
import type { Tile as Box } from './layout'
import type { ThumbSource } from './use-thumb'

import { css } from '@emotion/react'
import { Film, Star } from 'lucide-react'
import { memo } from 'react'

import Check from './check'
import { durationText } from './labels'
import { sliceKey, useThumb } from './use-thumb'

/** One tile. `thumb` names its picture for the grid's `ThumbSource`, and `tint` is shown while it loads. */
export type GridItem = { id: Id, name: string, starred: boolean, media?: Media, tint?: string, thumb?: string }

export const gridItem = (node: FileNode, content: Content): GridItem => ({
  id: node.id,
  name: node.name,
  starred: node.starred,
  media: content.media,
  tint: content.thumbs?.tint,
  thumb: content.thumbs && sliceKey(content.thumbs.grid),
})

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

// What a tile needs for a note at its full size, and for a star beside it, selected or not.
const NOTE_WIDTH = 64
const NOTE_AND_STAR_WIDTH = 106

// On a tile too narrow for a margin beside its text, it reaches the edge.
const noteStyle = css`
  right: clamp(0px, 100% - ${NOTE_WIDTH}px, 4px);
  bottom: 4px;
  padding: 4px;
  border-radius: 6px;
  background: var(--elevated);
  color: var(--text);
  font-size: 11px;

  [aria-selected='true'] > & {
    right: clamp(0px, 100% - ${NOTE_WIDTH}px, 14px);
    bottom: 14px;
  }
`

const smallNoteStyle = css`
  padding-inline: 2px;
  font-size: 10px;
`

type Props = {
  item: GridItem
  /** What is to be known of it here, on a chip in the corner and in its label. */
  note?: string
  index: number
  box: Box
  thumbs: ThumbSource
  selectable: boolean
  selected: boolean
  active: boolean
  onPick: (index: number, how: 'open' | 'toggle' | 'range', event: MouseEvent) => void
}

const Tile = ({ item, note, index, box, thumbs, selectable, selected, active, onPick }: Props) => {
  const { media } = item
  const url = useThumb(item.thumb, thumbs)
  const video = media?.kind === 'video'
  return (
    <div
      role="gridcell"
      id={`tile-${item.id}`}
      aria-label={note ? `${item.name}, ${note}` : item.name}
      aria-selected={selectable ? selected : undefined}
      data-active={active || undefined}
      css={style}
      style={{ left: box.left, width: box.width }}
      onClick={event => onPick(index, event.shiftKey ? 'range' : 'open', event)}
    >
      <div css={frameStyle} style={{ background: item.tint ?? 'var(--control)' }}>
        {url ? <img src={url} alt="" draggable={false} /> : video && item.thumb === undefined ? <Film size={20} aria-hidden /> : null}
        {video && media.durationMs !== undefined && !note ? <span css={cornerStyle} style={{ right: 8 }}>{durationText(media.durationMs)}</span> : null}
        {item.starred ? (
          <span css={cornerStyle} style={{ left: 8, bottom: note && box.width < NOTE_AND_STAR_WIDTH ? 28 : undefined }}>
            <Star size={14} fill="currentColor" aria-label="Favorite" />
          </span>
        ) : null}
      </div>
      {note ? <span css={[cornerStyle, noteStyle, box.width < NOTE_WIDTH && smallNoteStyle]}>{note}</span> : null}
      {selectable ? (
        <Check
          className="check"
          label={`Select ${item.name}`}
          checked={selected}
          onToggle={event => onPick(index, event.shiftKey ? 'range' : 'toggle', event)}
        />
      ) : null}
    </div>
  )
}

export default memo(Tile)
