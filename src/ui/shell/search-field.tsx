import { css } from '@emotion/react'
import { Search } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useLocation, useSearch } from 'wouter'

import { inPhotos } from '../photos/in-photos'

const style = css`
  position: relative;
  flex: 1;
  min-width: 0;
  max-width: 560px;

  svg {
    position: absolute;
    top: 8px;
    left: 10px;
    color: var(--muted);
    pointer-events: none;
  }

  input {
    width: 100%;
    height: 32px;
    padding: 0 10px 0 34px;
    border: 1px solid var(--border-strong);
    border-radius: 6px;
    background: var(--bg);
    font-size: 14px;
  }
`

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))

/** Searches every file and folder outside the trash through `?q=`, or the photos from Photos and Albums. The `/` key focuses it. */
const SearchField = () => {
  const input = useRef<HTMLInputElement>(null)
  const [location, navigate] = useLocation()
  const query = new URLSearchParams(useSearch()).get('q') ?? ''

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || typing(event.target)) return
      if (document.querySelector('dialog[open], [role="menu"]')) return
      event.preventDefault()
      input.current?.focus()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const base = inPhotos(location) ? '/photos' : '/files'

  const change = (value: string) => {
    const searching = location === base && query !== ''
    navigate(value === '' ? base : `${base}?q=${encodeURIComponent(value)}`, { replace: searching })
  }

  return (
    <div css={style} role="search">
      <Search size={16} aria-hidden />
      <input
        ref={input}
        type="search"
        aria-label="Search"
        placeholder="Search"
        value={query}
        onInput={event => change(event.currentTarget.value)}
      />
    </div>
  )
}

export default SearchField
