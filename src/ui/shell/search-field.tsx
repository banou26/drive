import { css } from '@emotion/react'
import { Search, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useLocation, useSearch } from 'wouter'

import { inPhotos } from '../photos/in-photos'
import IconButton from '../shared/icon-button'
import { NARROW } from './top-bar-style'

const style = css`
  display: flex;
  flex: 1;
  align-items: center;
  gap: 12px;
  min-width: 0;
  max-width: 740px;
  height: 46px;
  padding: 0 9px 0 18px;
  border-radius: 24px;
  background: var(--control-hover);
  color: var(--muted);
  transition: background 140ms, box-shadow 140ms;

  &:focus-within {
    background: var(--elevated);
    box-shadow: var(--shadow);
    outline: 2px solid var(--focus);
  }

  > svg {
    flex: none;
  }

  input {
    flex: 1;
    min-width: 0;
    height: 100%;
    padding: 0;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--text);
    font-size: 16px;
    appearance: none;

    &::placeholder {
      color: var(--muted);
      opacity: 1;
    }

    &::-webkit-search-cancel-button {
      display: none;
    }
  }

  kbd {
    margin-right: 6px;
    padding: 0 7px;
    border: 1px solid var(--border-strong);
    border-radius: 5px;
    font: inherit;
    font-size: 13px;
  }

  &:focus-within kbd {
    visibility: hidden;
  }

  ${NARROW} {
    height: 42px;
    padding: 0 5px 0 12px;
    gap: 8px;

    kbd {
      display: none;
    }
  }
`

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))

/** Typing opens one history entry. Clearing it returns to the exact folder, provider or album we left. */
const SearchField = () => {
  const input = useRef<HTMLInputElement>(null)
  const [location, navigate] = useLocation()
  const params = new URLSearchParams(useSearch())
  const query = params.get('q') ?? ''
  const photos = inPhotos(location)
  const base = photos ? '/photos' : '/files'

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || typing(event.target)) return
      if (document.querySelector('dialog[open], [role="menu"]')) return
      event.preventDefault()
      input.current?.select()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const change = (value: string) => {
    const searching = location === base && query !== ''
    if (!value && searching && history.state?.driveSearch) {
      history.back()
      return
    }
    const next = new URLSearchParams()
    if (value) next.set('q', value)
    if (!photos && location.startsWith('/files')) {
      for (const key of ['provider', 'type', 'modified']) {
        const filter = params.get(key)
        if (filter) next.set(key, filter)
      }
    }
    navigate(next.size ? `${base}?${next}` : base, {
      replace: searching,
      state: searching ? history.state : { driveSearch: true },
    })
  }

  return (
    <div css={style} role="search">
      <Search size={20} aria-hidden />
      <input
        ref={input}
        type="search"
        aria-label="Search"
        aria-keyshortcuts="/"
        placeholder={photos ? 'Search in Photos' : 'Search in Drive'}
        value={query}
        onInput={event => change(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') {
            event.preventDefault()
            if (query) change('')
            else input.current?.blur()
          }
          if (event.key === 'Enter') document.querySelector<HTMLElement>('main [role="grid"]')?.focus()
        }}
      />
      {query ? (
        <IconButton icon={X} label="Clear search" onClick={() => {
          change('')
          input.current?.focus()
        }} />
      ) : <kbd aria-hidden>/</kbd>}
    </div>
  )
}

export default SearchField
