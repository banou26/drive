import type { MediaTools } from '../../app/media'
import type { ShareLink } from '../../domain/share-codec'
import type { ShareManifest } from '../../domain/types'
import type { Sort } from '../files/listing'
import type { Objects } from './objects'
import type { Place } from './place'

import { css } from '@emotion/react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { reportMailto } from '../../domain/share-codec'
import { errorCode } from '../../platform/port'
import { site, SITE_NAME } from '../../site'
import { download } from '../../transfer/streams'
import { zipStream } from '../../transfer/zip'
import { linkPaths, segment } from '../../transfer/zip-paths'
import { deviceZone } from '../photos/labels'
import Button from '../shared/button'
import { linkSummary } from '../shared/format'
import AboutLinks from './about-links'
import AlbumView from './album-view'
import FolderView from './folder-view'
import { headStyle } from './frame'
import LinkViewer from './link-viewer'
import { albumDays, entriesOf } from './listing'
import { loadManifest, openFile } from './objects'
import { placeOf, stateOf } from './place'

const pageStyle = css`
  display: flex;
  flex-direction: column;
  height: 100%;
`

const titleStyle = css`
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 16px;
  padding: 20px 16px 4px;

  > div {
    display: flex;
    flex: 1 1 240px;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  h1 {
    margin: 0;
    font-size: 20px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  span {
    color: var(--muted);
    font-size: 13px;
    font-variant-numeric: tabular-nums;
  }
`

const lineStyle = css`
  margin: 0;
  padding: 32px 16px;
  font-size: 15px;
`

type State = 'loading' | 'invalid' | 'gone' | 'failed' | ShareManifest

const LINES = {
  invalid: 'This link is not valid.',
  gone: 'This link is no longer available.',
  failed: 'This link cannot be opened.',
}

const failureOf = (error: unknown): State => {
  const code = errorCode(error)
  return code === 'not-found' ? 'gone' : code === 'integrity' || code === 'invalid' ? 'invalid' : 'failed'
}

/** A folder or album link: the list of files it was made with, opened from the key in the fragment. */
const LinkShare = ({ objects, link, media }: { objects: Objects, link: ShareLink, media: MediaTools }) => {
  const [state, setState] = useState<State>('loading')
  const [saved, setSaved] = useState<unknown>(() => history.state)
  const [sort, setSort] = useState<Sort>({ key: 'name', dir: 'asc' })
  const [zone] = useState(() => deviceZone())
  const pushed = useRef(false)
  const manifest = typeof state === 'string' ? null : state
  const name = manifest?.name ?? link.name ?? 'Shared link'

  useEffect(() => {
    document.title = `${name} - ${SITE_NAME[site]}`
  }, [name])

  useEffect(() => {
    loadManifest(objects, link).then(setState, (error: unknown) => setState(failureOf(error)))
  }, [objects, link])

  useEffect(() => {
    const back = () => {
      pushed.current = false
      setSaved(history.state)
    }
    addEventListener('popstate', back)
    return () => removeEventListener('popstate', back)
  }, [])

  const days = useMemo(() => (manifest?.kind === 'album' ? albumDays(manifest, zone) : []), [manifest, zone])

  if (typeof state === 'string') {
    return (
      <div css={pageStyle}>
        <header css={headStyle}>
          <a href="/">{SITE_NAME[site]}</a>
          <AboutLinks report={null} />
        </header>
        {state === 'loading' ? null : <p css={lineStyle}>{LINES[state]}</p>}
      </div>
    )
  }

  const loaded = state
  const place = placeOf(saved, loaded)
  const album = loaded.kind === 'album'
  const entries = album ? [] : entriesOf(loaded, place.folder, sort)
  const order = album ? days.flatMap(day => day.files) : entries.flatMap(entry => ('file' in entry ? [entry.file] : []))

  const move = (next: Place, how: 'push' | 'replace') => {
    const state = stateOf(next)
    if (how === 'push') history.pushState(state, '', location.href)
    else history.replaceState(state, '', location.href)
    setSaved(state)
  }

  const open = (next: Place) => {
    if (next.item !== null) pushed.current = true
    move(next, 'push')
  }

  const close = () => {
    if (!pushed.current) return move({ ...place, item: null }, 'replace')
    pushed.current = false
    history.back()
  }

  const saveAll = () => {
    const at = linkPaths(loaded)
    void download(`${segment(loaded.name)}.zip`, {
      size: null,
      read: signal => zipStream(loaded.files.map((file, index) => ({
        path: at[index] ?? file.name,
        modifiedAt: file.modifiedAt,
        open: () => openFile(objects, file),
      })), signal),
    }).catch(() => {})
  }

  return (
    <div css={pageStyle}>
      <header css={headStyle}>
        <a href="/">{SITE_NAME[site]}</a>
        <AboutLinks report={{ href: reportMailto(link.locator), label: 'Report this link' }} />
      </header>
      <div css={titleStyle}>
        <div>
          <h1>{loaded.name}</h1>
          <span>{linkSummary(loaded.files.length, loaded.madeAt)}</span>
        </div>
        <Button kind="primary" onClick={saveAll}>Download all</Button>
      </div>
      {album
        ? <AlbumView objects={objects} manifest={loaded} days={days} zone={zone} onOpen={item => open({ folder: 0, item })} />
        : <FolderView manifest={loaded} folder={place.folder} entries={entries} sort={sort} onSort={setSort} onOpen={open} />}
      {place.item !== null ? (
        <LinkViewer
          objects={objects}
          media={media}
          manifest={loaded}
          order={order}
          item={place.item}
          album={album}
          onShow={item => move({ ...place, item }, 'replace')}
          onClose={close}
        />
      ) : null}
    </div>
  )
}

export default LinkShare
