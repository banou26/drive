import type { ComponentType } from 'react'
import type { ByteSource } from '../../backends/port'
import type { Media } from '../../transfer/media'

import { css } from '@emotion/react'
import { File } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { kindOf, SNIFF_BYTES } from '../../domain/sniff'
import { openMedia } from '../../transfer/media'
import { formatSize } from '../shared/format'
import Fallback from './fallback'

const fillStyle = css`
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  min-height: 0;
`

const imageStyle = css`
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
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

type Shown = { image: string } | { audio: string } | { text: string } | 'video' | 'none' | 'failed' | null

type Props = { name: string, size: number, source: ByteSource, onDownload: () => void, onError?: (error: unknown) => void }

type VideoProps = { source: ByteSource, onFail: () => void }

const bytesOf = async (stream: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(stream).arrayBuffer())

const VideoSlot = ({ source, onFail }: VideoProps) => {
  const [Player, setPlayer] = useState<ComponentType<VideoProps> | null>(null)
  const failed = useRef(onFail)
  useEffect(() => {
    failed.current = onFail
  })

  useEffect(() => {
    let live = true
    import('./video').then(module => live && setPlayer(() => module.default), () => live && failed.current())
    return () => {
      live = false
    }
  }, [])

  return Player ? <Player source={source} onFail={onFail} /> : <Fallback line="Loading" delayed />
}

/** A file's content, shown by what its first bytes are and never by its name or declared type alone. */
const Preview = ({ name, size, source, onDownload, onError }: Props) => {
  const [shown, setShown] = useState<Shown>(null)
  const reported = useRef(onError)
  useEffect(() => {
    reported.current = onError
  })

  useEffect(() => {
    let live = true
    let media: Media | null = null
    void (async () => {
      try {
        const kind = kindOf(name, size, await bytesOf(source.read(0, Math.min(SNIFF_BYTES, source.size))))
        if ('mime' in kind) {
          media = await openMedia(source, kind.mime)
          if (!live) return media.close()
          setShown(kind.kind === 'image' ? { image: media.url } : { audio: media.url })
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
      media?.close()
    }
  }, [name, size, source])

  const fail = () => setShown('failed')

  if (shown === null) return <Fallback line="Loading" delayed />
  if (shown === 'failed') return <Fallback line="This file cannot be opened." onDownload={onDownload} />
  if (shown === 'video') return <VideoSlot source={source} onFail={fail} />
  if (shown === 'none') {
    return (
      <Fallback line="No preview for this file." onDownload={onDownload}>
        <File size={40} aria-hidden />
        <span css={nameStyle}>{name}</span>
        <span>{formatSize(size)}</span>
      </Fallback>
    )
  }
  if ('text' in shown) return <pre css={textStyle}>{shown.text}</pre>
  return (
    <div css={fillStyle}>
      {'image' in shown
        ? <img css={imageStyle} src={shown.image} alt={name} onError={fail} />
        : <audio css={audioStyle} src={shown.audio} controls onError={fail} />}
    </div>
  )
}

export default Preview
