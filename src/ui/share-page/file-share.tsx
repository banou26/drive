import type { MediaTools } from '../../app/media'
import type { ByteSource } from '../../backends/port'
import type { ShareLink } from '../../domain/share-codec'
import type { Platform } from '../../platform/port'

import { css } from '@emotion/react'
import { useEffect, useState } from 'react'

import { reportMailto } from '../../domain/share-codec'
import { errorCode } from '../../platform/port'
import { site, SITE_NAME } from '../../site'
import { download } from '../../transfer/streams'
import Button from '../shared/button'
import { formatSize } from '../shared/format'
import Preview from '../viewer/preview'
import Stage from '../viewer/stage'
import AboutLinks from './about-links'
import { headStyle, pageClipStyle, pageStyle } from './frame'

const columnStyle = css`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 16px;
  max-width: 720px;
  margin: 0 auto;
  padding: 32px 16px 48px;

  h1 {
    max-width: 100%;
    margin: 0;
    font-size: 20px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  p {
    margin: 0;
    font-size: 15px;
  }
`

const titleStyle = css`
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-width: 100%;
`

const sizeStyle = css`
  color: var(--muted);
  font-size: 14px;
  font-variant-numeric: tabular-nums;
`

const previewStyle = css`
  width: 100%;
  height: min(60vh, 480px);
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);

  &:has(.media-player-frame) {
    overflow: visible;
    background: transparent;

    .media-player-frame {
      border-radius: 7px;
    }
  }
`

type State = 'loading' | 'invalid' | 'gone' | 'failed' | ByteSource

const failureOf = (error: unknown): State => {
  const code = errorCode(error)
  return code === 'not-found' ? 'gone' : code === 'integrity' || code === 'invalid' ? 'invalid' : 'failed'
}

const LINES = {
  invalid: 'This link is not valid.',
  gone: 'This file is no longer available.',
  failed: 'This file cannot be opened.',
}

/** One shared file, opened from the key in the link's fragment, which never leaves this page. */
const FileShare = ({ objects, link, media }: { objects: Platform['objects'], link: ShareLink | null, media: MediaTools }) => {
  const [state, setState] = useState<State>(link ? 'loading' : 'invalid')
  const name = link?.name ?? 'Shared file'

  useEffect(() => {
    document.title = `${name} - ${SITE_NAME[site]}`
  }, [name])

  useEffect(() => {
    if (!link) return
    objects.get(link.locator, link.key).then(
      blob => setState({ size: blob.size, read: (start, end) => blob.slice(start, end).stream() }),
      error => setState(failureOf(error)),
    )
  }, [objects, link])

  const save = (source: ByteSource) =>
    void download(name, { size: source.size, read: signal => source.read(0, source.size, signal) }).catch(() => {})

  return (
    <div css={pageStyle}>
      <div css={pageClipStyle}>
        <header css={headStyle}>
          <a href="/">{SITE_NAME[site]}</a>
        </header>
        <main css={columnStyle}>
          {typeof state === 'string' ? (
            state === 'loading' ? null : <p>{LINES[state]}</p>
          ) : (
            <>
              <div css={titleStyle}>
                <h1>{name}</h1>
                <span css={sizeStyle}>{formatSize(state.size)}</span>
              </div>
              <div css={previewStyle}>
                <Stage>
                  <Preview
                    name={name}
                    size={state.size}
                    source={state}
                    media={media}
                    onDownload={() => save(state)}
                    onError={error => {
                      const failure = failureOf(error)
                      if (failure !== 'failed') setState(failure)
                    }}
                  />
                </Stage>
              </div>
              <Button kind="primary" onClick={() => save(state)}>Download</Button>
            </>
          )}
          <AboutLinks report={link && typeof state !== 'string' ? { href: reportMailto(link.locator), label: 'Report this file' } : null} />
        </main>
      </div>
    </div>
  )
}

export default FileShare
