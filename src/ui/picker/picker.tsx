import type { Item, Link } from '../../app/attaching'
import type { Picking } from '../../app/picking'
import type { Id, LibraryView } from '../../domain/types'
import type { Entry, Place } from './entries'
import type { Notice } from './notice'
import type { KeyboardEvent } from 'react'

import { css } from '@emotion/react'
import { ArrowLeft, Search } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import { filesOf, keyOf, linkOf, linkTo, refusalOf } from '../../app/attaching'
import { isLiveFolder } from '../files/listing'
import Button from '../shared/button'
import Checkbox from '../shared/checkbox'
import IconButton from '../shared/icon-button'
import { useLatest } from '../shared/use-latest'
import { useVirtual } from '../shared/use-virtual'
import { makeFailure, offersPlaces } from '../sharing/links'
import { entriesOf, factsOf } from './entries'
import { NoticeAction, useEscape } from './notice'
import PickerRow, { PICKER_ROW } from './picker-row'

const style = css`
  display: flex;
  flex-direction: column;
  height: 100%;

  header {
    display: grid;
    flex: none;
    gap: 8px;
    padding: 12px 16px 8px;
  }

  nav {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    height: 40px;
  }

  nav > span {
    overflow: hidden;
    font-size: 16px;
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`

const searchStyle = css`
  display: flex;
  align-items: center;
  gap: 10px;
  height: 42px;
  padding: 0 14px;
  border: 1px solid var(--border-ctrl);
  border-radius: 21px;
  background: var(--surface);

  &:focus-within {
    outline: 2px solid var(--focus);
    outline-offset: -1px;
  }

  svg {
    flex: none;
    color: var(--muted);
  }

  input {
    flex: 1;
    min-width: 0;
    height: 100%;
    padding: 0;
    border: 0;
    outline: none;
    background: transparent;
    font-size: 16px;
  }
`

const tabStyle = css`
  &[aria-current], &[aria-current]:hover {
    background: var(--accent-wash);
  }
`

const listStyle = css`
  position: relative;
  flex: 1;
  min-height: 112px;
  overflow-y: auto;
  border-block: 1px solid var(--border);
  background: var(--surface);
  outline: none;

  &:focus-visible [data-active], &:focus-visible:not(:has([data-active])) {
    box-shadow: inset 0 0 0 2px var(--focus);
  }

  p {
    margin: 48px 16px;
    color: var(--muted);
    text-align: center;
  }
`

// On the left: a notice of FKN covers the bottom right corner for some seconds as the picker opens.
const footStyle = css`
  display: grid;
  flex: none;
  gap: 10px;
  padding: 12px 16px max(12px, env(safe-area-inset-bottom));
  font-size: 14px;

  p {
    margin: 0;
    color: var(--muted);
  }

  [role='alert'] {
    color: var(--danger);
    overflow-wrap: anywhere;
  }

  > div {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  > div button {
    height: 38px;
    padding-inline: 16px;
    border-radius: 20px;
  }

  [aria-disabled='true'] {
    opacity: 0.5;
    cursor: default;
  }
`

const TABS: ReadonlyArray<[string, Place]> = [['Recent', 'recent'], ['Files', { folder: null }], ['Albums', 'albums']]

const idOf = (item: Item) => `pick-${keyOf(item)}`

const nameOf = (view: LibraryView, { kind, target }: Item) => (kind === 'album' ? view.albums : view.nodes).get(target)?.name ?? ''

type Props = {
  picking: Picking
  /** What is in the way of reading or storing the library now. */
  notice: Notice | null
  /** How many links the app still takes. */
  max: number
  /** Takes all of them or none: only `false` says that it took none. */
  attach: (links: Link[]) => Promise<boolean>
  cancel: () => unknown
}

/** Files, folders and albums to tick, whose links go to the app that shows this page. */
const Picker = ({ picking: { library, thumb, makeLinks }, notice, max, attach, cancel }: Props) => {
  const view = useSyncExternalStore(library.subscribe, library.view)
  const [place, setPlace] = useState<Place>('recent')
  const [query, setQuery] = useState('')
  const [ticked, setTicked] = useState<ReadonlyMap<string, Item>>(new Map())
  const [places, setPlaces] = useState(false)
  const [working, setWorking] = useState<{ done: number, total: number, paused?: boolean } | null>(null)
  const [errors, setErrors] = useState<readonly string[]>([])
  const making = useRef<AbortController | null>(null)

  const [now] = useState(Date.now)
  const entries = useMemo(() => entriesOf(view, place, query, now), [view, place, query, now])
  const { ref, start, end, viewport } = useVirtual(entries.length, PICKER_ROW, 0)
  /** The row the keyboard is on, the first one until it moves. Only the list takes the focus, since most rows are not in the page. */
  const [activeKey, setActive] = useState<string | null>(null)
  const found = entries.findIndex(entry => keyOf(entry.item) === activeKey)
  const active = Math.max(0, found)
  const current = entries[active]

  const latest = useLatest(found)

  useLayoutEffect(() => {
    const list = ref.current
    const at = latest.current
    // Only for a move of the person: what another device adds or deletes leaves the list where it is.
    if (!list || (activeKey !== null && at < 0)) return
    const top = Math.max(0, at) * PICKER_ROW
    if (top < list.scrollTop) list.scrollTop = top
    else if (top + PICKER_ROW > list.scrollTop + list.clientHeight) list.scrollTop = top + PICKER_ROW - list.clientHeight
  }, [activeKey, place, query, ref, latest])

  // What was ticked may be gone since, deleted on another device.
  const items = useMemo(() => [...ticked.values()].filter(item => refusalOf(view, item) === null), [view, ticked])
  const unshared = useMemo(() => items.filter(item => linkOf(view, item) === null), [view, items])
  const offers = useMemo(() => unshared.some(item => filesOf(view, item).some(file => offersPlaces(view, file))), [view, unshared])
  const folder = typeof place === 'object' && place.folder !== null && isLiveFolder(view, place.folder) ? view.nodes.get(place.folder) : undefined

  const isFree = ({ item }: Entry, refusal = refusalOf(view, item)) =>
    working === null && refusal === null && (ticked.has(keyOf(item)) || items.length < max)

  const tick = ({ item }: Entry) => {
    ref.current?.focus({ preventScroll: true })
    setActive(keyOf(item))
    setTicked(before => {
      const next = new Map(before)
      if (!next.delete(keyOf(item))) next.set(keyOf(item), item)
      return next
    })
  }

  const search = (text: string) => {
    setQuery(text)
    setActive(null)
  }

  const go = (next: Place, on: string | null = null) => {
    setQuery('')
    setPlace(next)
    setActive(on)
  }

  /** The button pressed for it goes with the folder left, so the list takes the focus. */
  const enter = (id: Id | null, on?: string) => {
    go({ folder: id }, on)
    ref.current?.focus({ preventScroll: true })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || !current) return
    const steps: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: viewport, PageUp: -viewport, Home: -Infinity, End: Infinity }
    const next = entries[Math.min(entries.length - 1, Math.max(0, active + (steps[event.key] ?? 0)))]
    if (event.key in steps && next) setActive(keyOf(next.item))
    else if (event.key !== 'Enter' && event.key !== ' ') return
    // One held down goes into one folder and ticks one row.
    else if (!event.repeat) {
      if (event.key === 'Enter' && current.open !== undefined) enter(current.open)
      else if (isFree(current)) tick(current)
    }
    event.preventDefault()
  }

  const leave = () => {
    making.current?.abort()
    cancel()
  }

  useEscape(() => (query ? search('') : leave()))

  /** Makes the links that are missing, offers all of them to the app, and answers what to say when it has not taken them. */
  const hand = async (signal: AbortSignal): Promise<readonly string[]> => {
    const failed = await makeLinks(items, { places: places && offers, signal, onProgress: (done, total, paused) => setWorking({ done, total, paused }) })
    if (signal.aborted) return []
    const reasons = Map.groupBy(items.filter(item => failed.has(keyOf(item))), item => makeFailure(failed.get(keyOf(item))))
    if (failed.size > 0) return [...reasons].map(([reason, those]) => `${those.map(item => nameOf(view, item)).join(', ')}: ${reason}`)
    const links = items.flatMap(item => linkTo(library.view(), item) ?? [])
    // One can have been stopped meanwhile on another device.
    const taken = links.length < items.length ? null : await attach(links).catch(() => null)
    if (taken === null) return ['These could not be attached. Try again.']
    return taken ? [] : ['The message cannot take these. Pick fewer.']
  }

  const send = async () => {
    making.current = new AbortController()
    setErrors([])
    setWorking({ done: 0, total: 0 })
    setErrors(await hand(making.current.signal))
    setWorking(null)
  }

  return (
    <div css={style}>
      <header>
        <div css={searchStyle} role="search">
          <Search size={18} aria-hidden />
          <input type="search" aria-label="Search" placeholder="Search" value={query} onChange={event => search(event.currentTarget.value)} />
        </div>
        <nav aria-label="Drive">
          {folder && !query ? (
            <>
              <IconButton icon={ArrowLeft} label="Back" onClick={() => enter(folder.parentId, keyOf({ kind: 'folder', target: folder.id }))} />
              <span>{folder.name}</span>
            </>
          ) : TABS.map(([label, tab]) => (
            <Button
              key={label}
              kind="quiet"
              css={tabStyle}
              aria-current={!query && (tab === place || (typeof tab === 'object' && typeof place === 'object')) ? 'page' : undefined}
              onClick={() => go(tab)}
            >
              {label}
            </Button>
          ))}
        </nav>
      </header>
      <div
        ref={ref}
        css={listStyle}
        role="grid"
        aria-label={query ? 'Search' : folder?.name ?? TABS.find(([, tab]) => tab === place)?.[0] ?? 'Files'}
        aria-multiselectable
        aria-rowcount={entries.length}
        aria-activedescendant={current && active >= start && active < end ? idOf(current.item) : undefined}
        tabIndex={0}
        onKeyDown={onKeyDown}
      >
        {entries.length === 0 ? <p>{query ? 'Nothing found' : place === 'albums' ? 'No albums' : 'No files'}</p> : (
          <div role="rowgroup" style={{ position: 'relative', height: entries.length * PICKER_ROW }}>
            {entries.slice(start, end).map((entry, offset) => {
              const { item, open } = entry
              const refusal = refusalOf(view, item)
              return (
                <PickerRow
                  key={keyOf(item)}
                  id={idOf(item)}
                  index={start + offset}
                  entry={entry}
                  facts={factsOf(view, entry, refusal)}
                  ticked={ticked.has(keyOf(item))}
                  free={isFree(entry, refusal)}
                  active={start + offset === active}
                  thumb={thumb}
                  onTick={() => tick(entry)}
                  onOpen={open === undefined ? undefined : () => enter(open)}
                />
              )
            })}
          </div>
        )}
      </div>
      <footer css={footStyle}>
        {notice ? <div role="alert"><span>{notice.line}</span><NoticeAction notice={notice} onPress={() => ref.current?.focus({ preventScroll: true })} /></div> : null}
        {errors.map(error => <div key={error} role="alert">{error}</div>)}
        {working?.paused ? <p role="status">Upload limit reached for this hour. Keep this open to finish.</p> : null}
        {offers && !working ? <Checkbox label="Include places" checked={places} onChange={setPlaces} /> : null}
        <p>{items.length === 0 ? `Pick up to ${max}.` : 'Anyone with the link can open it.'}</p>
        <div>
          <Button
            kind="primary"
            disabled={items.length === 0}
            // Not `disabled` while it works, which would take the focus from it.
            aria-disabled={working !== null || undefined}
            onClick={() => {
              if (!working) void send()
            }}
          >
            {working
              ? working.total > 1 ? `Preparing ${working.done} of ${working.total}` : 'Preparing'
              : `${unshared.length > 0 ? 'Share and attach' : 'Attach'}${items.length > 1 ? ` ${items.length}` : ''}`}
          </Button>
          <Button onClick={leave}>Cancel</Button>
        </div>
      </footer>
    </div>
  )
}

export default Picker
