import type { KeyboardEvent } from 'react'
import type { Content, FileNode } from '../../domain/types'

import { css } from '@emotion/react'
import { ChevronLeft, ChevronRight, Download, ImagePlus, Info, Link2, Star, Trash2, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from 'wouter'

import { isFile } from '../../domain/types'
import AddToAlbumDialog from '../albums/add-to-album-dialog'
import { useLibrary, useSession } from '../context'
import { liveIds } from '../files/listing'
import { inPhotos } from '../photos/in-photos'
import IconButton from '../shared/icon-button'
import { messageOf } from '../shared/message'
import ShareDialog from '../sharing/share-dialog'
import FileBody from './file-body'
import InfoPanel from './info-panel'
import { afterRemoval, rememberedSequence, sequenceOf, stepFrom } from './sequence'
import { useViewer, useViewerItem } from './use-viewer'

const style = css`
  width: 100vw;
  max-width: none;
  height: 100%;
  max-height: none;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: var(--bg);
  color: var(--text);

  &[open] {
    display: grid;
    grid-template-rows: 56px minmax(0, 1fr);
  }
`

// Opened from Photos or an album, the viewer is black whatever the theme.
const darkStyle = css`
  --bg: #000;
  --surface: #000;
  --text: #fff;
  --muted: rgba(255, 255, 255, 0.72);
  --border: rgba(255, 255, 255, 0.14);
  --hover-wash: rgba(255, 255, 255, 0.12);
  --accent: #4c8dff;
  --focus: #6ca2ff;
  color-scheme: dark;
  background: #000;
  color: #fff;
`

const mainStyle = css`
  position: relative;
  display: flex;
  min-height: 0;
`

const headStyle = css`
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 0 8px;
  border-bottom: 1px solid var(--border);
`

const nameStyle = css`
  min-width: 0;
  margin: 0;
  overflow: hidden;
  font-size: 15px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
`

const countStyle = css`
  flex: none;
  color: var(--muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
`

const actionsStyle = css`
  display: flex;
  flex: none;
  gap: 4px;
  margin-left: auto;
`

const bodyStyle = css`
  position: relative;
  display: grid;
  flex: 1;
  min-width: 0;
  grid-template-columns: 48px minmax(0, 1fr) 48px;
  align-items: center;
  min-height: 0;

  > div {
    height: 100%;
    min-width: 0;
  }
`

const edgeStyle = css`
  justify-self: center;
`

const errorStyle = css`
  position: absolute;
  bottom: 16px;
  left: 50%;
  margin: 0;
  color: var(--danger);
  font-size: 13px;
  transform: translateX(-50%);
`

const starredStyle = css`
  color: var(--accent);
`

// Left and Right belong to the element in focus when it is a control of its own.
const OWN_KEYS = 'audio, input, [data-player]'

const Open = ({ node, content }: { node: FileNode, content: Content }) => {
  const session = useSession()
  const { view } = useLibrary()
  const viewer = useViewer()
  const ref = useRef<HTMLDialogElement>(null)
  const [location] = useLocation()
  const [sharing, setSharing] = useState(false)
  const [adding, setAdding] = useState(false)
  const [info, setInfo] = useState(false)
  const [error, setError] = useState<{ id: string, text: string } | null>(null)
  const ids = sequenceOf(view, node.id, rememberedSequence())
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
      css={[style, inPhotos(location) && darkStyle]}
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
            <FileBody key={node.id} id={node.id} name={node.name} size={content.size} onDownload={download} />
          </div>
          <IconButton css={edgeStyle} icon={ChevronRight} label="Next" disabled={!next} onClick={() => next && viewer.show(next)} />
          {error?.id === node.id ? <p role="alert" css={errorStyle}>{error.text}</p> : null}
        </div>
        {info ? <InfoPanel node={node} content={content} /> : null}
      </div>
      {sharing ? <ShareDialog id={node.id} onClose={() => setSharing(false)} /> : null}
      {adding ? <AddToAlbumDialog ids={[node.id]} onClose={() => setAdding(false)} /> : null}
    </dialog>,
    document.body,
  )
}

/** Every file opens here, over the list it was opened from, named by `?item=`. */
const Viewer = () => {
  const item = useViewerItem()
  const { view } = useLibrary()
  const viewer = useViewer()
  const node = item === null ? undefined : view.nodes.get(item)
  const file = node && isFile(node) && liveIds(view).has(node.id) ? node : null
  const content = file ? view.contents.get(file.contentId) : undefined
  const gone = item !== null && (!file || !content)
  const latest = useRef(viewer)
  useEffect(() => {
    latest.current = viewer
  })

  useEffect(() => {
    if (gone) latest.current.close()
  }, [gone])

  return file && content ? <Open node={file} content={content} /> : null
}

export default Viewer
