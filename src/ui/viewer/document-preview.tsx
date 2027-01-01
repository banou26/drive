import type { ShownFile } from '@banou/hitch/file'
import type { ByteSource } from '../../backends/port'

import { showFile } from '@banou/hitch/file'
import { css } from '@emotion/react'
import { useEffect, useRef } from 'react'

import { useLatest } from '../shared/use-latest'
import { forwardKey, makeViewedFile, openSafeUrl, readTheme } from './document-helpers'

const frameStyle = css`
  width: 100%;
  height: 100%;
  min-height: 0;
`

type Props = {
  name: string
  format: 'pdf' | 'office'
  source: ByteSource
  onFail: () => void
}

/** Read-only PDF and Office viewer backed by Hitch's same-origin `/viewers/frame.html`. */
const DocumentPreview = ({ name, format, source, onFail }: Props) => {
  const hostRef = useRef<HTMLDivElement>(null)
  const fail = useLatest(onFail)

  useEffect(() => {
    const el = hostRef.current
    if (!el) return
    const abort = new AbortController()
    let shown: ShownFile | undefined

    const updateTheme = () => shown?.look({ theme: readTheme(el) })
    const observer = new MutationObserver(updateTheme)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    const media = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null
    media?.addEventListener('change', updateTheme)

    void showFile(el, {
      viewers: new URL('/viewers/frame.html', location.origin),
      file: makeViewedFile(name, format, source, abort.signal),
      look: { language: navigator.language || 'en', size: 'large', canEdit: false },
      theme: readTheme(el),
      signal: abort.signal,
      host: {
        failed: () => {
          if (!abort.signal.aborted) fail.current()
        },
        open: openSafeUrl,
        key: pressed => forwardKey(el, pressed),
      },
    }).then(
      opened => {
        if (abort.signal.aborted) {
          opened.close()
          return
        }
        shown = opened
      },
      () => {
        if (!abort.signal.aborted) fail.current()
      },
    )

    return () => {
      observer.disconnect()
      media?.removeEventListener('change', updateTheme)
      abort.abort()
      shown?.close()
    }
  }, [name, format, source, fail])

  return <div ref={hostRef} css={frameStyle} data-document-viewer />
}

export default DocumentPreview
