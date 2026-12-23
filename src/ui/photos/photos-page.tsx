import type { Picked } from '../../transfer/uploads'
import type { FilterLink } from '../files/filter'

import { css } from '@emotion/react'
import { useMemo, useState } from 'react'
import { useLocation, useSearch } from 'wouter'

import { groupByDay, searchPhotos, timeline } from '../../domain/photos'
import { useLibrary, useSession } from '../context'
import FilterLinks from '../files/filter'
import { dropped, pickFiles } from '../files/pick'
import { toolbarStyle } from '../files/toolbar'
import { useSelection } from '../files/use-selection'
import { useTrash } from '../files/use-trash'
import Button from '../shared/button'
import { messageOf } from '../shared/message'
import { useViewer } from '../viewer/use-viewer'
import { dayAt, dayLabel, deviceZone } from './labels'
import { aspectOf } from './layout'
import PhotoBar, { barStyle } from './photo-bar'
import PhotoGrid from './photo-grid'
import { gridItem } from './tile'
import { intoPhotos } from './upload-path'
import { useLibraryThumbs } from './use-thumb'

export const noticeStyle = css`
  flex: none;
  margin: 0;
  padding: 0 16px 8px;
  color: var(--danger);
  font-size: 13px;
`

const FILTERS: FilterLink[] = [
  ['all', 'All', '/photos'],
  ['favorites', 'Favorites', '/photos?filter=favorites'],
]

/** Every photo and video under root `Photos`, newest first, by the day it was taken. */
const PhotosPage = () => {
  const session = useSession()
  const trash = useTrash()
  const { view } = useLibrary()
  const viewer = useViewer()
  const [, navigate] = useLocation()
  const params = new URLSearchParams(useSearch())
  const query = (params.get('q') ?? '').trim()
  const favorites = params.get('filter') === 'favorites'
  const [now] = useState(Date.now)
  const zone = deviceZone(now)
  const days = useMemo(() => {
    const all = timeline(view)
    const kept = favorites ? all.filter(item => item.node.starred) : all
    return groupByDay(query === '' ? kept : searchPhotos(kept, query, zone), zone)
  }, [view, favorites, query, zone])
  const items = useMemo(() => days.flatMap(day => day.items.map(item => gridItem(item.node, item.content))), [days])
  const thumbs = useLibraryThumbs()
  const groups = useMemo(() => {
    const today = dayAt(now, zone)
    return days.map(day => ({ day: day.day, label: dayLabel(day.day, today), aspects: day.items.map(item => aspectOf(item.media)) }))
  }, [days, now, zone])
  const [selection, dispatch] = useSelection(`${favorites}:${query}`)
  const chosen = days.flatMap(day => day.items).filter(item => selection.selected.has(item.node.id)).map(item => item.node)
  const [notice, setNotice] = useState<string | null>(null)

  const run = (work: Promise<unknown>) => {
    setNotice(null)
    work.catch((error: unknown) => setNotice(messageOf(error)))
  }

  const upload = (picking: Promise<Picked[]>) =>
    run(picking.then(picked => (picked.length > 0 ? session.uploads.add(intoPhotos(picked), null) : undefined)))

  const clear = () => dispatch({ type: 'clear' })

  return (
    <>
      {chosen.length > 0 ? <PhotoBar chosen={chosen} onClear={clear} run={run} /> : (
        <div css={[toolbarStyle, barStyle]}>
          <h1 css={{ margin: 0, fontSize: 22, fontWeight: 500 }}>Photos</h1>
          <FilterLinks current={query !== '' ? null : favorites ? 'favorites' : 'all'} links={FILTERS} />
        </div>
      )}
      {notice ? <p role="alert" css={noticeStyle}>{notice}</p> : null}
      <PhotoGrid
        label="Photos"
        items={items}
        groups={groups}
        thumbs={thumbs}
        selection={selection}
        dispatch={dispatch}
        scrubber
        onOpen={index => {
          const item = items[index]
          if (item) viewer.open(item.id, items.map(each => each.id))
        }}
        onDelete={() => {
          clear()
          run(trash(chosen.map(node => node.id)))
        }}
        onDrop={transfer => upload(dropped(transfer))}
        empty={query !== '' || favorites ? 'Nothing found' : (
          <>
            No photos yet
            <Button onClick={() => upload(pickFiles())}>Upload photos</Button>
            <Button onClick={() => navigate('/photos/import')}>Import from Google Photos</Button>
          </>
        )}
      />
    </>
  )
}

export default PhotosPage
