import type { Album } from '../../domain/types'
import type { Anchor } from '../shared/menu'

import { css } from '@emotion/react'
import { Ellipsis } from 'lucide-react'
import { Link } from 'wouter'

import { albumCover, albumItems } from '../../domain/photos'
import { useLibrary } from '../context'
import { sliceKey, useLibraryThumbs, useThumb } from '../photos/use-thumb'
import { itemsText } from '../shared/format'
import IconButton from '../shared/icon-button'

const style = css`
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
`

const coverStyle = css`
  display: block;
  aspect-ratio: 1;
  overflow: hidden;
  border-radius: 8px;

  img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
`

const footStyle = css`
  display: flex;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;

  a {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
  }

  span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`

const nameStyle = css`
  font-size: 14px;
  font-weight: 500;
`

const countStyle = css`
  color: var(--muted);
  font-size: 13px;
`

type Props = { album: Album, onMenu: (album: Album, anchor: Anchor) => void }

const AlbumCard = ({ album, onMenu }: Props) => {
  const { view } = useLibrary()
  const cover = albumCover(view, album)
  const content = cover ? view.contents.get(cover.contentId) : undefined
  const url = useThumb(content?.thumbs && sliceKey(content.thumbs.grid), useLibraryThumbs())
  const href = `/albums/${album.id}`
  return (
    <li css={style}>
      <Link href={href} css={coverStyle} tabIndex={-1} aria-hidden style={{ background: content?.thumbs?.tint ?? 'var(--control)' }}>
        {url ? <img src={url} alt="" draggable={false} /> : null}
      </Link>
      <div css={footStyle}>
        <Link href={href}>
          <span css={nameStyle}>{album.name}</span>
          <span css={countStyle}>{itemsText(albumItems(view, album.id).length)}</span>
        </Link>
        <IconButton icon={Ellipsis} label={`More for ${album.name}`} aria-haspopup="menu" onClick={event => onMenu(album, event.currentTarget)} />
      </div>
    </li>
  )
}

export default AlbumCard
