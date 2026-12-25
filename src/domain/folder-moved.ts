import type { Row, Seen } from './folder-agreed'

import { dirOf, dirsOf, nameOf, rebased } from './folder-names'
import { folded } from './name'

type Item = { path: string, kind: string, modified: number, hash: string | undefined }

/** `kind` is what a file has in common with any that it can be: the size, and with nothing in it the name too. */
const itemOf = (path: string, { size, modified }: Seen, hash: string | undefined): Item =>
  ({ path, kind: size === 0 ? `0 ${nameOf(path)}` : `${size}`, modified, hash })

const lastNames = (count: number) => (path: string) => path.split('/').slice(-count).join('/')
/** What a file may keep of its path when it moves, the surest first. */
const KEPT: readonly ((path: string) => string)[] = [lastNames(3), lastNames(2), nameOf, dirOf, () => '']

/** Takes those of `left` and of `free` together, one by one, where `signOf` says the same of both. */
const pair = <T extends { path: string }>(left: Set<T>, free: Set<T>, signOf: (item: T) => string, pairs: Map<string, string>) => {
  if (left.size === 0) return
  const bySign = new Map([...Map.groupBy(free, signOf)].map(([sign, all]) => [sign, all.values()]))
  for (const item of left) {
    const found = bySign.get(signOf(item))?.next().value
    if (!found) continue
    pairs.set(item.path, found.path)
    left.delete(item)
    free.delete(found)
  }
}

/**
 * Which new file each file is that is gone from its place: one that holds the same, and of several the nearest. Thousands can
 * have one size or hold the same, so each is looked up, and none is compared with all others.
 */
export const findMoved = (gone: readonly Row[], fresh: readonly (readonly [string, Seen | null])[], { shaOf, hashOf, isMoving }: {
  /** The SHA-256 of what was agreed, where Drive knows it. */
  shaOf: (row: Row) => string | undefined
  hashOf: (path: string) => string | undefined
  isMoving: (path: string) => boolean
}): {
  movedTo: ReadonlyMap<string, string>
  /** New files that have to be hashed first. */
  unclear: readonly string[]
  /** Those that are gone for sure: no new file is one of them, or may turn out to be. */
  lost: ReadonlySet<string>
} => {
  const movedTo = new Map<string, string>()
  const items = gone.filter(({ path }) => !isMoving(path)).map(row => itemOf(row.path, row, shaOf(row)))
  const files = fresh.flatMap(([path, seen]) => (seen ? [itemOf(path, seen, hashOf(path))] : []))
  const free = new Set(files.filter(({ path }) => !isMoving(path)))

  // A content without a hash is told by its time, which a move keeps.
  const hashed = new Set(items.filter(({ hash }) => hash))
  const timed = new Set(items.filter(({ hash }) => !hash))
  // Where only the case of letters is another one, no file is read for it.
  pair(hashed, free, ({ path, kind, modified }) => `${kind} ${modified} ${folded(path)}`, movedTo)
  for (const kept of KEPT) {
    pair(hashed, free, ({ path, kind, hash }) => `${kind} ${hash} ${kept(path)}`, movedTo)
    pair(timed, free, ({ path, kind, modified }) => `${kind} ${modified} ${kept(path)}`, movedTo)
  }

  const open = new Set([...hashed].map(({ kind }) => kind))
  const unclear = [...free].filter(({ kind, hash }) => !hash && open.has(kind))
  const maybe = new Set([...unclear, ...files.filter(({ path }) => isMoving(path))].map(({ kind }) => kind))
  const lost = new Set([...hashed, ...timed].filter(({ kind }) => !maybe.has(kind)).map(({ path }) => path))
  return { movedTo, unclear: unclear.map(({ path }) => path), lost }
}

/** Each of `gone` with the one of `fresh` that has the most names in common with it, from the end of the path on. */
const byNames = (gone: Iterable<string>, fresh: readonly string[]): ReadonlyMap<string, string> => {
  const pairs = new Map<string, string>()
  if (fresh.length === 0) return pairs
  const setOf = (paths: Iterable<string>) => new Set([...paths].map(path => ({ path })))
  const [left, free] = [setOf(gone), setOf(fresh)]
  const deepest = fresh.reduce((most, path) => Math.max(most, path.split('/').length), 0)
  for (let count = deepest; count > 0; count--) pair(left, free, ({ path }) => lastNames(count)(path), pairs)
  return pairs
}

/**
 * Where files that are `lost` may be all the same, in new `files` that the browser lists but cannot open, or in new folders of that kind.
 * On Windows that is so once a path has 260 characters, as in a folder that got a longer name, and nothing but their names tells them then.
 */
export const findHidden = (lost: ReadonlySet<string>, lostDirs: readonly string[], files: readonly string[], dirs: readonly string[]): ReadonlyMap<string, string> => {
  const hidden = new Map(byNames(lost, files))
  const dirAt = byNames(lostDirs, dirs)
  for (const path of dirAt.size > 0 ? lost : []) {
    const dir = dirsOf(path).find(each => dirAt.has(each))
    if (dir !== undefined && !hidden.has(path)) hidden.set(path, rebased(path, dir, dirAt.get(dir) ?? ''))
  }
  return hidden
}
