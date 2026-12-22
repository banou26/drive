import type { KeyboardEvent } from 'react'
import type { MediaTools } from '../../app/media'
import type { ShareManifest } from '../../domain/types'
import type { Objects } from './objects'

import { ChevronLeft, ChevronRight, Download, Info, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { withoutPlace } from '../../domain/share-manifest'
import { download } from '../../transfer/streams'
import IconButton from '../shared/icon-button'
import { factRows } from '../viewer/info'
import InfoPanel from '../viewer/info-panel'
import { actionsStyle, bodyStyle, countStyle, darkStyle, edgeStyle, headStyle, mainStyle, nameStyle, OWN_KEYS, viewerStyle } from '../viewer/viewer-style'
import LinkFile from './link-file'
import { openFile } from './objects'

type Props = {
  objects: Objects
  media: MediaTools
  manifest: ShareManifest
  /** The files it steps through, by index, in the order the list or grid shows them. */
  order: readonly number[]
  item: number
  /** An album's dark lightbox, with its Info panel. */
  album: boolean
  onShow: (item: number) => void
  onClose: () => void
}

/** One file of a link, read only, over the list it was opened from. */
const LinkViewer = ({ objects, media, manifest, order, item, album, onShow, onClose }: Props) => {
  const ref = useRef<HTMLDialogElement>(null)
  const [info, setInfo] = useState(false)
  const file = manifest.files[item]
  const at = order.indexOf(item)
  const previous = at > 0 ? order[at - 1] : undefined
  const next = at >= 0 ? order[at + 1] : undefined
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  })

  useLayoutEffect(() => {
    const dialog = ref.current
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialog?.showModal()
    return () => {
      dialog?.close()
      if (opener?.isConnected) opener.focus()
    }
  }, [])

  if (!file) return null

  const save = () =>
    void openFile(objects, file).then(source => download(file.name, { size: source.size, read: signal => source.read(0, source.size, signal) })).catch(() => {})

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    if ((event.target as HTMLElement).closest(OWN_KEYS) || ref.current?.querySelector('[data-zoomed]')) return
    const target = event.key === 'ArrowLeft' ? previous : next
    event.preventDefault()
    if (target !== undefined) onShow(target)
  }

  return createPortal(
    <dialog
      ref={ref}
      css={[viewerStyle, album && darkStyle]}
      aria-label={file.name}
      onKeyDown={onKeyDown}
      onCancel={event => {
        event.preventDefault()
        close.current()
      }}
    >
      <header css={headStyle}>
        <IconButton icon={X} label="Close" onClick={onClose} />
        <h2 css={nameStyle} title={file.name}>{file.name}</h2>
        <span css={countStyle}>{`${at + 1} of ${order.length}`}</span>
        <div css={actionsStyle}>
          {album ? <IconButton icon={Info} label="Info" aria-pressed={info} onClick={() => setInfo(!info)} /> : null}
          <IconButton icon={Download} label="Download" onClick={save} />
        </div>
      </header>
      <div css={mainStyle}>
        <div css={bodyStyle}>
          <IconButton
            css={edgeStyle}
            icon={ChevronLeft}
            label="Previous"
            disabled={previous === undefined}
            onClick={() => previous !== undefined && onShow(previous)}
          />
          <div>
            <LinkFile key={item} objects={objects} media={media} file={file} onDownload={save} />
          </div>
          <IconButton css={edgeStyle} icon={ChevronRight} label="Next" disabled={next === undefined} onClick={() => next !== undefined && onShow(next)} />
        </div>
        {info ? <InfoPanel rows={factRows(manifest.places || !file.media ? file : { ...file, media: withoutPlace(file.media) })} /> : null}
      </div>
    </dialog>,
    document.body,
  )
}

export default LinkViewer
