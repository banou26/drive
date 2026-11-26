import type { KeyboardEvent } from 'react'
import type { Id, LibraryView } from '../../domain/types'

import { css } from '@emotion/react'
import { Folder } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'

import { childrenOf, parentOf, subtreeOf } from '../../domain/tree'
import { isFile } from '../../domain/types'
import { useLibrary, useSession } from '../context'
import Button from '../shared/button'
import Dialog, { dialogActions, dialogError } from '../shared/dialog'
import { applied, messageOf } from '../shared/message'
import { compareRows } from './listing'

const treeStyle = css`
  max-height: 320px;
  margin: 0;
  padding: 4px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 6px;
  list-style: none;
`

const optionStyle = css`
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 32px;
  padding-right: 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  font-size: 14px;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;

  span {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  &:hover:not(:disabled) {
    background: var(--hover-wash);
  }

  &[aria-checked='true'] {
    background: var(--accent-wash);
    color: var(--accent);
  }

  &:disabled {
    color: var(--muted);
    cursor: default;
  }
`

type Option = { id: Id | null, name: string, depth: number }

/** Every live folder that can take `ids`, depth first, with the moved nodes and everything under them left out. */
export const moveTargets = (view: LibraryView, ids: readonly Id[]): Option[] => {
  const excluded = new Set(subtreeOf(view, ids))
  const byName = compareRows({ key: 'name', dir: 'asc' })
  const walk = (parentId: Id | null, depth: number): Option[] =>
    childrenOf(view, parentId)
      .filter(node => !isFile(node) && node.trashedAt === null && !excluded.has(node.id))
      .map(node => ({ node, date: 0, size: null }))
      .sort(byName)
      .flatMap(({ node }) => [{ id: node.id, name: node.name, depth }, ...walk(node.id, depth + 1)])
  return [{ id: null, name: 'Files', depth: 0 }, ...walk(null, 1)]
}

const MoveDialog = ({ ids, onClose }: { ids: readonly Id[], onClose: () => void }) => {
  const { actions } = useSession()
  const { view } = useLibrary()
  const list = useRef<HTMLUListElement>(null)
  const options = useMemo(() => moveTargets(view, ids), [view, ids])
  const parents = new Set(ids.map(id => parentOf(view, id)))
  const here = parents.size === 1 ? [...parents][0] : undefined
  const [target, setTarget] = useState<Id | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const enabled = options.filter(option => option.id !== here)
  const current = enabled.find(option => option.id === target) ?? enabled[0]

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (step === 0 || !current) return
    event.preventDefault()
    const next = enabled[Math.min(enabled.length - 1, Math.max(0, enabled.indexOf(current) + step))]
    if (!next) return
    setTarget(next.id)
    list.current?.querySelector<HTMLElement>(`[data-index="${options.indexOf(next)}"]`)?.focus()
  }

  const move = async () => {
    if (target === undefined) return
    try {
      await applied(actions.move(ids, target))
      onClose()
    } catch (failure) {
      setError(messageOf(failure))
    }
  }

  return (
    <Dialog title="Move to" onClose={onClose}>
      <ul ref={list} css={treeStyle} role="radiogroup" aria-label="Folder" onKeyDown={onKeyDown}>
        {options.map((option, index) => (
          <li key={option.id ?? ''}>
            <button
              type="button"
              role="radio"
              data-index={index}
              aria-checked={option.id === target}
              aria-disabled={option.id === here}
              disabled={option.id === here}
              tabIndex={option === current ? 0 : -1}
              css={optionStyle}
              style={{ paddingLeft: 8 + option.depth * 16 }}
              onClick={() => setTarget(option.id)}
            >
              <Folder size={16} aria-hidden />
              <span>{option.name}</span>
            </button>
          </li>
        ))}
      </ul>
      {error ? <p role="alert" css={dialogError}>{error}</p> : null}
      <div css={dialogActions}>
        <Button onClick={onClose}>Cancel</Button>
        <Button kind="primary" disabled={target === undefined} onClick={() => void move()}>Move</Button>
      </div>
    </Dialog>
  )
}

export default MoveDialog
