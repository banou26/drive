import type { MouseEvent } from 'react'
import type { Content, FileNode, Id, Media } from '../../domain/types'
import type { Tile as Box } from './layout'
import type { ThumbSource } from './use-thumb'

import { css } from '@emotion/react'
import { Film, Image, Star } from 'lucide-react'
import { memo } from 'react'

import { fileExtension } from '../../domain/media-kind'
import { mediaFor } from '../../domain/photos'
import Check from './check'
import { durationText } from './labels'
import { sliceKey, useThumb } from './use-thumb'

/** One tile. `thumb` names its picture for the grid's `ThumbSource`, and `tint` is shown while it loads. */
export type GridItem = { id: Id, name: string, starred: boolean, media?: Media, tint?: string, thumb?: string }

export const gridItem = (node: FileNode, content: Content, media?: Media): GridItem => ({
  id: node.id,
  name: node.name,
  starred: node.starred,
  media: media ?? mediaFor(node, content) ?? undefined,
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

const plainStyle = css`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
`

const plainLabelStyle = css`
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.04em;
  line-height: 1;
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
  thumbs: ThumbSource
  selectable: boolean
  selected: boolean
  active: boolean
  onPick: (index: number, how: 'open' | 'toggle' | 'range', event: MouseEvent) => void
}

const Tile = ({ item, index, box, thumbs, selectable, selected, active, onPick }: Props) => {
  const { media } = item
  const url = useThumb(item.thumb, thumbs)
  const video = media?.kind === 'video'
  const ext = fileExtension(item.name).toUpperCase()
  return (
    <div
      role="gridcell"
      id={`tile-${item.id}`}
      aria-label={item.name}
      aria-selected={selectable ? selected : undefined}
      data-active={active || undefined}
      css={style}
      style={{ left: box.left, width: box.width }}
      onClick={event => onPick(index, event.shiftKey ? 'range' : 'open', event)}
    >
      <div css={frameStyle} style={{ background: item.tint ?? 'var(--control)' }}>
        {url ? <img src={url} alt="" draggable={false} /> : item.thumb === undefined ? (
          video ? <Film size={20} aria-hidden /> : (
            <span css={plainStyle} aria-hidden>
              <Image size={20} aria-hidden />
              {ext ? <span css={plainLabelStyle}>{ext}</span> : null}
            </span>
          )
        ) : null}
        {video && media.durationMs !== undefined ? <span css={cornerStyle} style={{ right: 8 }}>{durationText(media.durationMs)}</span> : null}
        {item.starred ? <span css={cornerStyle} style={{ left: 8 }}><Star size={14} fill="currentColor" aria-label="Favorite" /></span> : null}
      </div>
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
