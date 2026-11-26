import type { Album } from '../../domain/types'
import type { GridItem } from '../photos/tile'

import { css } from '@emotion/react'
import { ArrowLeft } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'wouter'

import { albumItems } from '../../domain/photos'
import { useLibrary, useSession } from '../context'
import { toolbarStyle } from '../files/toolbar'
import { useSelection } from '../files/use-selection'
import { aspectOf } from '../photos/layout'
import PhotoBar, { barStyle } from '../photos/photo-bar'
import PhotoGrid from '../photos/photo-grid'
import { noticeStyle } from '../photos/photos-page'
import { messageOf } from '../shared/message'
import { useViewer } from '../viewer/use-viewer'
import { itemsText } from './count'

const backStyle = css`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 8px;
  margin-left: -8px;
  border-radius: 6px;
  color: var(--muted);
  font-size: 14px;

  &:hover {
    background: var(--hover-wash);
    color: var(--text);
  }
`

const titleStyle = css`
  flex: none;
  padding: 4px 16px 16px;

  h1 {
    margin: 0;
    font-size: 22px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  p {
    margin: 2px 0 0;
    color: var(--muted);
    font-size: 13px;
  }
`

const AlbumPage = ({ album }: { album: Album }) => {
  const session = useSession()
  const { view } = useLibrary()
  const viewer = useViewer()
  const items = useMemo(() => albumItems(view, album.id).flatMap((node): GridItem[] => {
    const content = view.contents.get(node.contentId)
    return content ? [{ node, content }] : []
  }), [view, album.id])
  const groups = useMemo(() => [{ day: '', label: null, aspects: items.map(item => aspectOf(item.content.media)) }], [items])
  const [selection, dispatch] = useSelection(album.id)
  const chosen = items.filter(item => selection.selected.has(item.node.id)).map(item => item.node)
  const [notice, setNotice] = useState<string | null>(null)
  const clear = () => dispatch({ type: 'clear' })

  const run = (work: Promise<unknown>) => {
    setNotice(null)
    work.catch((error: unknown) => setNotice(messageOf(error)))
  }

  return (
    <>
      {chosen.length > 0 ? <PhotoBar chosen={chosen} onClear={clear} run={run} album={album.id} /> : (
        <div css={[toolbarStyle, barStyle]}>
          <Link href="/albums" css={backStyle}>
            <ArrowLeft size={16} aria-hidden />
            Albums
          </Link>
        </div>
      )}
      <div css={titleStyle}>
        <h1>{album.name}</h1>
        <p>{itemsText(items.length)}</p>
      </div>
      {notice ? <p role="alert" css={noticeStyle}>{notice}</p> : null}
      <PhotoGrid
        label={album.name}
        items={items}
        groups={groups}
        selection={selection}
        dispatch={dispatch}
        onOpen={index => {
          const item = items[index]
          if (item) viewer.open(item.node.id, items.map(each => each.node.id))
        }}
        onDelete={() => {
          clear()
          run(session.actions.trash(chosen.map(node => node.id)))
        }}
        empty="This album is empty"
      />
    </>
  )
}

export default AlbumPage
