import type { Id } from './types'

import { rebased } from './folder-names'

/** A file of the folder as a look at it found it. */
export type Seen = { size: number, modified: number }

/** Whether two looks found the same file at a place, or both none, or both one that cannot be read. */
export const isSame = (a: Seen | null | undefined, b: Seen | null | undefined): boolean =>
  a === b || (!!a && !!b && a.size === b.size && a.modified === b.modified)

/** What the folder and Drive both held at `path` when they last agreed. */
export type Row = Seen & { path: string, node: Id, content: Id }

/** The folder at one moment. */
export type FolderNow = {
  /** Its files by path, `null` for one that cannot be read. */
  files: ReadonlyMap<string, Seen | null>
  /** The folders in it, those without a file too. */
  dirs: ReadonlySet<string>
  /** Those of `dirs` that cannot be read, so nobody knows what is in them. The root is the empty path. */
  closed: ReadonlySet<string>
}

/** What the two last agreed on: files by path, and the folder of Drive that each folder is. */
export type Agreed = { rows: ReadonlyMap<string, Row>, dirs: ReadonlyMap<string, Id> }

/**
 * One thing to do, at `path` or with the file of `row`.
 *
 * In the folder: `write` puts what `node` holds there, in the place of what was `seen`, `move` and `drop` take a file
 * elsewhere or out, `part` gives one a name of its own because Drive has another one there, `mkdir` and `rmdir` make and
 * remove a folder.
 *
 * In Drive: `take` makes a file of what is there, `replace` gives a file what is there now, `rename` and `renameDir` follow
 * what moved from `was` to its place, `into` another folder when that is given, `trash` and `trashDir` follow what is gone,
 * `make` makes a folder, and `join` goes on with the file that another computer made of the same one, and `leaves` this one's.
 *
 * `note`, `noteDir`, `forget` and `forgetDir` change only what was agreed. What names a folder is about all that is in it.
 */
export type Step =
  | { do: 'write', path: string, node: Id, content: Id, seen: Seen | null }
  | { do: 'move', row: Row, to: string }
  | { do: 'drop', row: Row }
  | { do: 'part', path: string, seen: Seen, to: string }
  | { do: 'mkdir', path: string, node: Id }
  | { do: 'rmdir', path: string }
  | { do: 'take', path: string, seen: Seen, into: Id | null }
  | { do: 'replace', row: Row, seen: Seen }
  | { do: 'rename', row: Row, was: string, into?: Id | null }
  | { do: 'renameDir', path: string, was: string, nodes: Id[], into?: Id | null }
  | { do: 'trash', row: Row }
  | { do: 'trashDir', path: string, nodes: Id[] }
  | { do: 'make', path: string, into: Id | null }
  | { do: 'join', row: Row, leaves: Id }
  | { do: 'note', row: Row, was?: string }
  | { do: 'noteDir', path: string, node: Id, was?: string }
  | { do: 'forget', path: string }
  | { do: 'forgetDir', path: string }

/** What a step made: the file as it is in the folder from now on, or the folder of Drive. */
export type Made = { row?: Row, node?: Id }

/** What changes in what was agreed, `null` for what is out of it. */
export type Changes = { rows: Map<string, Row | null>, dirs: Map<string, Id | null> }

/** What is agreed once a step is done. */
export const changesOf = (agreed: Agreed, step: Step, { row: madeRow, node: madeNode }: Made = {}): Changes => {
  const rows = new Map<string, Row | null>()
  const dirs = new Map<string, Id | null>()
  const set = (row: Row | undefined) => {
    if (row) rows.set(row.path, row)
  }
  /** Takes the folder `was` and all in it out, or to `to`. */
  const rebase = (was: string, to?: string) => {
    const isInIt = (path: string) => path === was || path.startsWith(`${was}/`)
    const [inside, below] = [[...agreed.rows.values()].filter(({ path }) => isInIt(path)), [...agreed.dirs].filter(([path]) => isInIt(path))]
    for (const { path } of inside) rows.set(path, null)
    for (const [path] of below) dirs.set(path, null)
    if (to === undefined) return
    for (const row of inside) set({ ...row, path: rebased(row.path, was, to) })
    for (const [path, node] of below) dirs.set(rebased(path, was, to), node)
  }
  switch (step.do) {
    case 'write': case 'take': case 'replace':
      set(madeRow)
      break
    case 'move':
      rows.set(step.row.path, null)
      set(madeRow)
      break
    case 'drop': case 'trash':
      rows.set(step.row.path, null)
      break
    case 'part': case 'forget':
      rows.set(step.path, null)
      break
    case 'rename': case 'note':
      if (step.was !== undefined) rows.set(step.was, null)
      set(step.row)
      break
    case 'join':
      set(step.row)
      break
    case 'mkdir':
      dirs.set(step.path, step.node)
      break
    case 'make':
      if (madeNode !== undefined) dirs.set(step.path, madeNode)
      break
    case 'noteDir':
      if (step.was !== undefined) rebase(step.was, step.path)
      dirs.set(step.path, step.node)
      break
    case 'renameDir':
      rebase(step.was, step.path)
      break
    case 'trashDir':
      rebase(step.path)
      break
    case 'rmdir': case 'forgetDir':
      dirs.set(step.path, null)
      break
  }
  return { rows, dirs }
}

/** Takes the changes over into the maps they are for. */
export const agree = (agreed: { rows: Map<string, Row>, dirs: Map<string, Id> }, { rows, dirs }: Changes): void => {
  const take = <T>(into: Map<string, T>, [path, value]: [string, T | null]) => (value === null ? into.delete(path) : into.set(path, value))
  for (const change of rows) take(agreed.rows, change)
  for (const change of dirs) take(agreed.dirs, change)
}

/** The places that a step is about, a folder for all in it. */
export const placesOf = (step: Step): string[] => {
  switch (step.do) {
    case 'move': return [step.row.path, step.to]
    case 'part': return [step.path, step.to]
    case 'rename': return [step.was, step.row.path]
    case 'renameDir': return [step.was, step.path]
    case 'note': return step.was === undefined ? [step.row.path] : [step.was, step.row.path]
    case 'noteDir': return step.was === undefined ? [step.path] : [step.was, step.path]
    case 'drop': case 'replace': case 'trash': case 'join': return [step.row.path]
    default: return [step.path]
  }
}
