import { showText } from '@banou/hitch/text'
import '@banou/hitch/text.css'
import { css } from '@emotion/react'
import { useEffect, useRef } from 'react'

const scrollStyle = css`
  width: 100%;
  height: 100%;
  overflow: auto;
  background: var(--surface);
  color: var(--text);
`

const bodyStyle = css`
  max-width: 760px;
  margin: 0 auto;
  padding: 24px 28px;
  --hitch-accent: var(--accent);
  --text-link: var(--accent);
`

const isSafeHref = (href: string): boolean => {
  try {
    const parsed = new URL(href, location.origin)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

/** Read-only Markdown viewer backed by Hitch's `showText`. */
const MarkdownPreview = ({ text }: { text: string }) => {
  const bodyRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = bodyRef.current
    if (!el) return
    const shown = showText(el, { text })
    const onClick = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest('a') : null
      if (!anchor) return
      const href = anchor.getAttribute('href')
      if (!href) return
      if (!isSafeHref(href)) {
        event.preventDefault()
        return
      }
      if (anchor.target === '_blank') {
        event.preventDefault()
        window.open(new URL(href, location.origin).href, '_blank', 'noopener,noreferrer')
      }
    }
    el.addEventListener('click', onClick)
    return () => {
      el.removeEventListener('click', onClick)
      shown.close()
    }
  }, [text])

  return (
    <div css={scrollStyle}>
      <div ref={bodyRef} css={bodyStyle} data-markdown-viewer />
    </div>
  )
}

export default MarkdownPreview
