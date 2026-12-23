import type { KeyboardEvent } from 'react'
import type { Id } from '../../domain/types'
import type { Row } from './listing'
import type { TreeRow } from './move-tree'

import { css } from '@emotion/react'
import { ChevronDown, ChevronRight, Folder, FolderPlus } from 'lucide-react'
import { useLayoutEffect, useMemo, useState } from 'react'

import { useCrawl, useLibrary } from '../context'
import Button from '../shared/button'
import Dialog, { dialogActions, dialogError } from '../shared/dialog'
import { applied, messageOf } from '../shared/message'
import { useVirtual } from '../shared/use-virtual'
import { foldersBeside, parentOfRow, placeOf } from './listed'
import { pathTo, treeRows } from './move-tree'
import NewFolderDialog from './new-folder-dialog'

const OPTION_HEIGHT = 40

const createStyle = css`
  && {
    margin-right: auto;
    padding-inline: 8px;
    color: var(--accent);
  }

  svg { flex: none; }

  @media (max-width: 375px) {
    span { display: none; }
  }
`

const scrollStyle = css`
  max-height: min(320px, 42dvh);
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 6px;
`

const treeStyle = css`
  position: relative;
  margin: 0;
  padding: 0;
  outline: none;
  list-style: none;

  li {
    position: absolute;
    right: 0;
    left: 0;
    display: flex;
    align-items: center;
    height: ${OPTION_HEIGHT}px;
    padding-right: 8px;
  }

  &:focus-visible [data-cursor] {
    box-shadow: inset 0 0 0 2px var(--focus);
  }
`

const toggleStyle = css`
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;

  &:hover {
    background: var(--hover-wash);
    color: var(--text);
  }
`

const optionStyle = css`
  display: flex;
  flex: 1;
  align-items: center;
  gap: 8px;
  min-width: 0;
  height: 36px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 14px;
  white-space: nowrap;
  cursor: pointer;

  span {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  &:hover:not([aria-disabled='true']) {
    background: var(--hover-wash);
  }

  &[aria-checked='true'] {
    background: var(--accent-wash);
    color: var(--accent);
  }

  &[aria-disabled='true'] {
    color: var(--muted);
    cursor: default;
  }
`

const optionId = (index: number) => `move-${index}`

type Props = { items: readonly Row[], onMove: (target: Id | null) => Promise<unknown>, onClose: () => void }

const MoveDialog = ({ items, onMove, onClose }: Props) => {
  const { view } = useLibrary()
  const crawl = useCrawl()
  const parents = new Set(items.map(item => parentOfRow(view, item)))
  const here = parents.size === 1 ? [...parents][0] : undefined
  const [expanded, setExpanded] = useState(() => pathTo(view, here))
  const rows = useMemo(
    () => treeRows(view, items.map(item => item.node.id), expanded, foldersBeside(view, crawl, items)),
    [view, crawl, items, expanded],
  )
  const [target, setTarget] = useState<Id | null | undefined>(undefined)
  const [cursorId, setCursor] = useState<Id | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const { ref, start, end } = useVirtual(rows.length, OPTION_HEIGHT, 0)
  const cursor = Math.max(0, rows.findIndex(row => row.id === (cursorId === undefined ? target : cursorId)))

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const top = cursor * OPTION_HEIGHT
    if (top < element.scrollTop) element.scrollTop = top
    else if (top + OPTION_HEIGHT > element.scrollTop + element.clientHeight) element.scrollTop = top + OPTION_HEIGHT - element.clientHeight
  }, [cursor, ref])

  const toggle = (row: TreeRow, open = !expanded.has(row.id)) => {
    const next = new Set(expanded)
    if (open) next.add(row.id)
    else next.delete(row.id)
    setExpanded(next)
  }

  const choose = (row: TreeRow) => {
    setCursor(row.id)
    if (row.id !== here) setTarget(row.id)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const row = rows[cursor]
    if (!row) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const next = rows[Math.min(rows.length - 1, Math.max(0, cursor + (event.key === 'ArrowDown' ? 1 : -1)))]
      if (next) choose(next)
    } else if (event.key === 'ArrowRight' && row.expandable) {
      toggle(row, true)
    } else if (event.key === 'ArrowLeft') {
      toggle(row, false)
    } else if (event.key === ' ') {
      choose(row)
    } else {
      return
    }
    event.preventDefault()
  }

  const move = async () => {
    if (target === undefined) return
    try {
      await applied(onMove(target))
      onClose()
    } catch (failure) {
      setError(messageOf(failure))
    }
  }

  const current = rows[cursor]
  const [creating, setCreating] = useState(false)
  const parent = target === undefined ? here ?? null : target
  const isOnStorage = placeOf(view, parent).id === undefined
  const created = (id: Id) => {
    setExpanded(pathTo(view, parent))
    setTarget(id)
    setCursor(id)
  }

  return (
    <Dialog title="Move to" onClose={onClose}>
      <div ref={ref} css={scrollStyle}>
        <ul
          css={treeStyle}
          role="radiogroup"
          aria-label="Folder"
          tabIndex={0}
          aria-activedescendant={current && cursor >= start && cursor < end ? optionId(cursor) : undefined}
          style={{ height: rows.length * OPTION_HEIGHT }}
          onKeyDown={onKeyDown}
        >
          {rows.slice(start, end).map((row, offset) => {
            const index = start + offset
            const open = expanded.has(row.id)
            return (
              <li key={row.id ?? ''} style={{ top: index * OPTION_HEIGHT, paddingLeft: 4 + row.depth * 16 }}>
                {row.expandable ? (
                  <button
                    type="button"
                    css={toggleStyle}
                    tabIndex={-1}
                    aria-label={`${open ? 'Collapse' : 'Expand'} ${row.name}`}
                    aria-expanded={open}
                    onClick={() => toggle(row)}
                  >
                    {open ? <ChevronDown size={16} aria-hidden /> : <ChevronRight size={16} aria-hidden />}
                  </button>
                ) : <span css={{ width: 24, flex: 'none' }} />}
                <div
                  id={optionId(index)}
                  role="radio"
                  aria-checked={row.id === target}
                  aria-disabled={row.id === here}
                  data-cursor={index === cursor || undefined}
                  css={optionStyle}
                  onClick={() => choose(row)}
                >
                  <Folder size={16} aria-hidden />
                  <span>{row.name}</span>
                </div>
              </li>
            )
          })}
        </ul>
      </div>
      {error ? <p role="alert" css={dialogError}>{error}</p> : null}
      <div css={dialogActions}>
        <Button
          kind="quiet"
          aria-label="New folder"
          title={`New folder in ${parent ? view.nodes.get(parent)?.name : 'Files'}`}
          css={createStyle}
          disabled={isOnStorage}
          onClick={() => setCreating(true)}
        >
          <FolderPlus size={19} aria-hidden />
          <span>New folder</span>
        </Button>
        <Button onClick={onClose}>Cancel</Button>
        <Button kind="primary" disabled={target === undefined} onClick={() => void move()}>Move</Button>
      </div>
      {creating ? <NewFolderDialog parentId={parent} onCreated={created} onClose={() => setCreating(false)} /> : null}
    </Dialog>
  )
}

export default MoveDialog
