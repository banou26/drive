import type { GooglePhotos } from '../../../app/google-photos'
import type { ThumbSource } from '../use-thumb'

import { css } from '@emotion/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'wouter'

import { itemsText } from '../../shared/format'
import { emptyStyle } from '../photo-grid'
import { useThumb } from '../use-thumb'
import Header from './header'
import { Nothing, Stopped } from './listing-state'
import { usePages } from './use-pages'

type Album = Awaited<ReturnType<GooglePhotos['albums']>>[number]

const listStyle = css`
  display: grid;
  flex: 1;
  grid-template-columns: repeat(auto-fill, minmax(168px, 1fr));
  align-content: start;
  gap: 24px 16px;
  min-height: 0;
  margin: 0;
  padding: 8px 16px 24px;
  overflow-y: auto;
  list-style: none;

  @media (max-width: 719px) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  li {
    min-width: 0;
  }
`

const cardStyle = css`
  display: flex;
  flex-direction: column;
  font-size: 14px;
  font-weight: 500;

  div {
    aspect-ratio: 1;
    margin-bottom: 8px;
    overflow: hidden;
    border-radius: 8px;
    background: var(--control);
  }

  img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  span + span {
    color: var(--muted);
    font-size: 13px;
    font-weight: 400;
  }
`

const Card = ({ album, picture }: { album: Album, picture: ThumbSource }) => {
  const ref = useRef<HTMLAnchorElement>(null)
  const [near, setNear] = useState(false)
  const url = useThumb((near && album.picture) || undefined, picture)

  // Pictures are fetched for the albums in view and the next ones, not for all of a long list.
  useEffect(() => {
    if (!ref.current) return
    const observer = new IntersectionObserver(([entry]) => setNear(entry?.isIntersecting === true), { rootMargin: '400px' })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])

  return (
    <li>
      <Link ref={ref} href={`/photos/import?album=${encodeURIComponent(album.key)}`} css={cardStyle}>
        <div>{url ? <img src={url} alt="" draggable={false} /> : null}</div>
        <span>{album.name}</span>
        <span>{itemsText(album.count)}</span>
      </Link>
    </li>
  )
}

/** The albums of Google Photos, under the names they get in Drive. */
const AlbumsView = ({ source, onSwitch }: { source: GooglePhotos, onSwitch: () => void }) => {
  const load = useCallback(() => source.albums().then(items => ({ items, next: null })), [source])
  const { items, state, picture, again } = usePages(source, load)
  return (
    <>
      <Header source={source} onSwitch={onSwitch} title="Google Photos" back={{ label: 'Back to Photos', href: '/photos' }} view="albums" />
      {items.length > 0 ? (
        <>
          <Stopped state={state} onAgain={again} />
          <ul css={listStyle} aria-label="Albums">
            {items.map(album => <Card key={album.key} album={album} picture={picture} />)}
          </ul>
        </>
      ) : <div css={emptyStyle}><Nothing state={state} onAgain={again} none="No albums" /></div>}
    </>
  )
}

export default AlbumsView
