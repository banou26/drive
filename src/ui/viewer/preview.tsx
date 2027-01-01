import type { MediaTools } from '../../app/media'
import type { ByteSource } from '../../backends/port'
import type { Media } from '../../transfer/media'
import type { SeekFrames } from './seek-frames'

import { css } from '@emotion/react'
import { File } from 'lucide-react'
import { useEffect, useState } from 'react'

import { kindOf, sniffInline, SNIFF_BYTES } from '../../domain/sniff'
import { openMedia } from '../../transfer/media'
import { formatSize } from '../shared/format'
import { useLatest } from '../shared/use-latest'
import Fallback from './fallback'
import { OnStage } from './stage'
import ZoomImage from './zoom-image'

const fillStyle = css`
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  min-height: 0;
`

const audioStyle = css`
  width: min(480px, calc(100% - 32px));
`

const textStyle = css`
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 16px;
  overflow: auto;
  background: var(--surface);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 13px;
  line-height: 1.5;
  tab-size: 2;
`

const nameStyle = css`
  max-width: 100%;
  overflow: hidden;
  color: var(--text);
  font-size: 15px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
`

type Shown =
  | { image: string }
  | { audio: string }
  | { text: string }
  | { markdown: string }
  | { document: 'pdf' | 'office' }
  | 'video'
  | 'none'
  | 'failed'
  | null

type Props = {
  name: string
  size: number
  source: ByteSource
  /** Decodes what the browser cannot show itself. */
  media: MediaTools
  /** A video's stored seek previews, when it has them. */
  seek?: SeekFrames
  onDownload: () => void
  onError?: (error: unknown) => void
}

const MAX_PICTURE = 100 * 1_048_576

const bytesOf = async (stream: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(stream).arrayBuffer())

const sourceOf = (blob: Blob): ByteSource => ({ size: blob.size, read: (start, end) => blob.slice(start, end).stream() })

const useLazyModule = <Module,>(load: () => Promise<Module>, active: boolean, onFail: () => void) => {
  const [imported, setImported] = useState<Module | null>(null)
  const latestLoad = useLatest(load)
  const latestFail = useLatest(onFail)

  useEffect(() => {
    if (!active) return
    let live = true
    latestLoad.current().then(module => {
      if (live) setImported(module)
    }, () => {
      if (live) latestFail.current()
    })
    return () => {
      live = false
    }
  }, [active, latestLoad, latestFail])

  return imported
}

/** A file's content, shown by what its first bytes are and never by its name or declared type alone. It needs a `Stage` around it. */
const Preview = ({ name, size, source, media: tools, seek, onDownload, onError }: Props) => {
  const [shown, setShown] = useState<Shown>(null)
  const reported = useLatest(onError)
  const fail = () => setShown('failed')
  const needsDocument = shown !== null && typeof shown === 'object' && 'document' in shown
  const needsMarkdown = shown !== null && typeof shown === 'object' && 'markdown' in shown
  const documentView = useLazyModule(() => import('./document-preview'), needsDocument, fail)
  const markdownView = useLazyModule(() => import('./markdown-preview'), needsMarkdown, fail)

  useEffect(() => {
    let live = true
    let media: Media | null = null
    const abort = new AbortController()
    void (async () => {
      try {
        const kind = kindOf(name, size, await bytesOf(source.read(0, Math.min(SNIFF_BYTES, source.size))))
        if ('mime' in kind) {
          media = await openMedia(source, kind.mime)
          if (!live) return media.close()
          setShown(kind.kind === 'image' ? { image: media.url } : { audio: media.url })
        } else if (kind.kind === 'heif' && source.size > MAX_PICTURE) {
          if (live) setShown('none')
        } else if (kind.kind === 'heif') {
          const picture = await tools.picture(await new Response(source.read(0, source.size)).blob(), abort.signal)
          const mime = picture && sniffInline(new Uint8Array(await picture.slice(0, 64).arrayBuffer()))
          if (!picture || !mime) {
            if (live) setShown('failed')
            return
          }
          media = await openMedia(sourceOf(picture), mime)
          if (!live) return media.close()
          setShown({ image: media.url })
        } else if (kind.kind === 'pdf' || kind.kind === 'office') {
          if (live) setShown({ document: kind.kind })
        } else if (kind.kind === 'markdown') {
          const markdown = new TextDecoder().decode(await bytesOf(source.read(0, source.size, abort.signal)))
          if (live) setShown({ markdown })
        } else if (kind.kind === 'text') {
          const text = new TextDecoder().decode(await bytesOf(source.read(0, source.size)))
          if (live) setShown({ text })
        } else if (live) {
          setShown(kind.kind)
        }
      } catch (error) {
        if (!live) return
        setShown('failed')
        reported.current?.(error)
      }
    })()
    return () => {
      live = false
      abort.abort()
      media?.close()
    }
  }, [name, size, source, tools, reported])

  if (shown === null) return <Fallback line="Loading" delayed />
  if (shown === 'failed') return <Fallback line="This file cannot be opened." onDownload={onDownload} />
  if (shown === 'video') return <OnStage source={source} seek={seek} onFail={fail} />
  if (shown === 'none') {
    return (
      <Fallback line="No preview for this file." onDownload={onDownload}>
        <File size={40} aria-hidden />
        <span css={nameStyle}>{name}</span>
        <span>{formatSize(size)}</span>
      </Fallback>
    )
  }
  if ('document' in shown) {
    return documentView
      ? <documentView.default name={name} format={shown.document} source={source} onFail={fail} />
      : <Fallback line="Loading" delayed />
  }
  if ('markdown' in shown) {
    return markdownView
      ? <markdownView.default text={shown.markdown} />
      : <Fallback line="Loading" delayed />
  }
  if ('text' in shown) return <pre css={textStyle}>{shown.text}</pre>
  if ('image' in shown) return <ZoomImage src={shown.image} alt={name} onError={fail} />
  return (
    <div css={fillStyle}>
      <audio css={audioStyle} src={shown.audio} controls onError={fail} />
    </div>
  )
}

export default Preview
