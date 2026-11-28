import type { KeyboardEvent } from 'react'
import type { ProviderInfo } from '../../domain/providers'
import type { Content, FileNode, Id } from '../../domain/types'

import { css } from '@emotion/react'
import { ChevronLeft, ChevronRight, Download, ImagePlus, Info, Link2, Star, Trash2, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from 'wouter'

import { parseCrawledFileId } from '../../domain/crawl'
import { providerInfoOf } from '../../domain/providers'
import { isFile } from '../../domain/types'
import AddToAlbumDialog from '../albums/add-to-album-dialog'
import { useCrawl, useLibrary, useSession } from '../context'
import { liveIds } from '../files/listing'
import { inPhotos } from '../photos/in-photos'
import IconButton from '../shared/icon-button'
import { messageOf } from '../shared/message'
import ShareDialog from '../sharing/share-dialog'
import FileBody from './file-body'
import { factRows, infoRows } from './info'
import InfoPanel from './info-panel'
import { afterRemoval, rememberedSequence, sequenceOf, stepFrom } from './sequence'
import { useViewer, useViewerItem } from './use-viewer'
import { actionsStyle, bodyStyle, countStyle, darkStyle, edgeStyle, errorStyle, headStyle, mainStyle, nameStyle, OWN_KEYS, viewerStyle } from './viewer-style'

const starredStyle = css`
  color: var(--accent);
`

const Open = ({ node, content }: { node: FileNode, content: Content }) => {
  const session = useSession()
  const { view } = useLibrary()
  const crawl = useCrawl()
  const viewer = useViewer()
  const ref = useRef<HTMLDialogElement>(null)
  const [location] = useLocation()
  const [sharing, setSharing] = useState(false)
  const [adding, setAdding] = useState(false)
  const [info, setInfo] = useState(false)
  const [error, setError] = useState<{ id: string, text: string } | null>(null)
  const ids = sequenceOf(view, node.id, rememberedSequence(), crawl)
  const previous = stepFrom(ids, node.id, -1)
  const next = stepFrom(ids, node.id, 1)
  const latest = useRef(viewer)
  useEffect(() => {
    latest.current = viewer
  })

  useLayoutEffect(() => {
    const dialog = ref.current
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialog?.showModal()
    return () => {
      dialog?.close()
      latest.current.forget()
      if (opener?.isConnected) opener.focus()
    }
  }, [])

  const run = (work: Promise<unknown>) => {
    const id = node.id
    setError(null)
    work.catch((failure: unknown) => setError({ id, text: messageOf(failure) }))
  }

  const download = () => run(session.download.file(node.id))

  const trash = () => {
    const after = afterRemoval(ids, node.id)
    if (after) viewer.show(after)
    else viewer.close()
    run(session.actions.trash([node.id]))
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    if ((event.target as HTMLElement).closest(OWN_KEYS) || ref.current?.querySelector('[data-zoomed]')) return
    const target = event.key === 'ArrowLeft' ? previous : next
    event.preventDefault()
    if (target) viewer.show(target)
  }

  return createPortal(
    <dialog
      ref={ref}
      css={[viewerStyle, inPhotos(location) && darkStyle]}
      aria-label={node.name}
      onKeyDown={onKeyDown}
      onCancel={event => {
        event.preventDefault()
        viewer.close()
      }}
    >
      <header css={headStyle}>
        <IconButton icon={X} label="Close" onClick={viewer.close} />
        <h2 css={nameStyle} title={node.name}>{node.name}</h2>
        <span css={countStyle}>{`${ids.indexOf(node.id) + 1} of ${ids.length}`}</span>
        <div css={actionsStyle}>
          <IconButton icon={Info} label="Info" aria-pressed={info} onClick={() => setInfo(!info)} />
          {content.media ? <IconButton icon={ImagePlus} label="Add to album" onClick={() => setAdding(true)} /> : null}
          <IconButton icon={Download} label="Download" onClick={download} />
          <IconButton icon={Link2} label="Share" onClick={() => setSharing(true)} />
          <span css={node.starred && starredStyle}>
            <IconButton
              icon={Star}
              fill={node.starred}
              label={node.starred ? 'Unstar' : 'Star'}
              aria-pressed={node.starred}
              onClick={() => run(session.actions.star([node.id], !node.starred))}
            />
          </span>
          <IconButton icon={Trash2} label="Move to trash" onClick={trash} />
        </div>
      </header>
      <div css={mainStyle}>
        <div css={bodyStyle}>
          <IconButton css={edgeStyle} icon={ChevronLeft} label="Previous" disabled={!previous} onClick={() => previous && viewer.show(previous)} />
          <div>
            <FileBody key={node.id} id={node.id} name={node.name} size={content.size} seek={content.thumbs?.seek} onDownload={download} />
          </div>
          <IconButton css={edgeStyle} icon={ChevronRight} label="Next" disabled={!next} onClick={() => next && viewer.show(next)} />
          {error?.id === node.id ? <p role="alert" css={errorStyle}>{error.text}</p> : null}
        </div>
        {info ? <InfoPanel rows={infoRows(node, content, view)} /> : null}
      </div>
      {sharing ? <ShareDialog id={node.id} onClose={() => setSharing(false)} /> : null}
      {adding ? <AddToAlbumDialog ids={[node.id]} onClose={() => setAdding(false)} /> : null}
    </dialog>,
    document.body,
  )
}

const OpenCrawled = ({
  id,
  backendId,
  provider,
  path,
  size,
  modified,
}: {
  id: Id
  backendId: Id
  provider: ProviderInfo
  path: string
  size: number
  modified: number
}) => {
  const session = useSession()
  const { view } = useLibrary()
  const crawl = useCrawl()
  const viewer = useViewer()
  const ref = useRef<HTMLDialogElement>(null)
  const [info, setInfo] = useState(false)
  const [error, setError] = useState<{ id: string, text: string } | null>(null)
  const name = path.split('/').at(-1) ?? path
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
  const ids = sequenceOf(view, id, rememberedSequence(), crawl)
  const previous = stepFrom(ids, id, -1)
  const next = stepFrom(ids, id, 1)
  const latest = useRef(viewer)
  useEffect(() => {
    latest.current = viewer
  })

  useLayoutEffect(() => {
    const dialog = ref.current
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialog?.showModal()
    return () => {
      dialog?.close()
      latest.current.forget()
      if (opener?.isConnected) opener.focus()
    }
  }, [])

  const run = (work: Promise<unknown>) => {
    setError(null)
    work.catch((failure: unknown) => setError({ id, text: messageOf(failure) }))
  }

  const download = () => run(session.crawl.download(backendId, path, size))

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    if ((event.target as HTMLElement).closest(OWN_KEYS) || ref.current?.querySelector('[data-zoomed]')) return
    const target = event.key === 'ArrowLeft' ? previous : next
    event.preventDefault()
    if (target) viewer.show(target)
  }

  const folderHref = dir ? `/files?path=${encodeURIComponent(dir)}` : '/files'
  const rows = [
    ...factRows({ name, size, modifiedAt: modified }),
    { key: 'providers' as const, text: `Stored in ${provider.name} (${provider.tag})` },
    { key: 'folder' as const, links: [{ text: 'Show in folder', href: folderHref }] },
  ]

  return createPortal(
    <dialog
      ref={ref}
      css={viewerStyle}
      aria-label={name}
      onKeyDown={onKeyDown}
      onCancel={event => {
        event.preventDefault()
        viewer.close()
      }}
    >
      <header css={headStyle}>
        <IconButton icon={X} label="Close" onClick={viewer.close} />
        <h2 css={nameStyle} title={name}>{name}</h2>
        <span css={countStyle}>{`${ids.indexOf(id) + 1} of ${ids.length}`}</span>
        <div css={actionsStyle}>
          <IconButton icon={Info} label="Info" aria-pressed={info} onClick={() => setInfo(!info)} />
          <IconButton icon={Download} label="Download" onClick={download} />
        </div>
      </header>
      <div css={mainStyle}>
        <div css={bodyStyle}>
          <IconButton css={edgeStyle} icon={ChevronLeft} label="Previous" disabled={!previous} onClick={() => previous && viewer.show(previous)} />
          <div>
            <FileBody key={id} id={id} name={name} size={size} load={() => session.crawl.open(backendId, path, size)} onDownload={download} />
          </div>
          <IconButton css={edgeStyle} icon={ChevronRight} label="Next" disabled={!next} onClick={() => next && viewer.show(next)} />
          {error?.id === id ? <p role="alert" css={errorStyle}>{error.text}</p> : null}
        </div>
        {info ? <InfoPanel rows={rows} /> : null}
      </div>
    </dialog>,
    document.body,
  )
}

/** Every file opens here, over the list it was opened from, named by `?item=`. */
const Viewer = () => {
  const item = useViewerItem()
  const { view } = useLibrary()
  const crawl = useCrawl()
  const viewer = useViewer()
  const crawledSpec = item === null ? null : parseCrawledFileId(item)
  const crawledProvider = crawledSpec ? providerInfoOf(view, crawledSpec.backendId) : null
  const crawledEntry = crawledSpec && crawledProvider
    ? crawl.byBackend.get(crawledSpec.backendId)?.entries.find(each => each.path === crawledSpec.path)
    : undefined
  const node = item === null || crawledSpec ? undefined : view.nodes.get(item)
  const file = node && isFile(node) && liveIds(view).has(node.id) ? node : null
  const content = file ? view.contents.get(file.contentId) : undefined
  const gone = item !== null && (crawledSpec
    ? !crawledProvider || (crawl.byBackend.has(crawledSpec.backendId) && !crawledEntry)
    : (!file || !content))
  const latest = useRef(viewer)
  useEffect(() => {
    latest.current = viewer
  })

  useEffect(() => {
    if (gone) latest.current.close()
  }, [gone])

  if (crawledSpec && crawledProvider && crawledEntry && item !== null) {
    return (
      <OpenCrawled
        id={item}
        backendId={crawledSpec.backendId}
        provider={crawledProvider}
        path={crawledEntry.path}
        size={crawledEntry.size}
        modified={crawledEntry.modified}
      />
    )
  }
  return file && content ? <Open node={file} content={content} /> : null
}

export default Viewer
