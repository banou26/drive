import type { Row, Seen } from './folder-agreed'

import { dirOf, nameOf } from './folder-names'
import { folded } from './name'

type Item = { path: string, kind: string, modified: number, hash: string | undefined }

/** `kind` is what a file has in common with any that it can be: the size, and with nothing in it the name too. */
const itemOf = (path: string, { size, modified }: Seen, hash: string | undefined): Item =>
  ({ path, kind: size === 0 ? `0 ${nameOf(path)}` : `${size}`, modified, hash })

const lastNames = (count: number) => (path: string) => path.split('/').slice(-count).join('/')
/** What a file may keep of its path when it moves, the surest first. */
const KEPT: readonly ((path: string) => string)[] = [lastNames(3), lastNames(2), nameOf, dirOf, () => '']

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

  /** Takes files and those that are gone together, one by one, where `signOf` says the same of both. */
  const pair = (left: Set<Item>, signOf: (item: Item) => string) => {
    if (left.size === 0) return
    const bySign = new Map([...Map.groupBy(free, signOf)].map(([sign, all]) => [sign, all.values()]))
    for (const item of left) {
      const file = bySign.get(signOf(item))?.next().value
      if (!file) continue
      movedTo.set(item.path, file.path)
      left.delete(item)
      free.delete(file)
    }
  }
  // A content without a hash is told by its time, which a move keeps.
  const hashed = new Set(items.filter(({ hash }) => hash))
  const timed = new Set(items.filter(({ hash }) => !hash))
  // Where only the case of letters is another one, no file is read for it.
  pair(hashed, ({ path, kind, modified }) => `${kind} ${modified} ${folded(path)}`)
  for (const kept of KEPT) {
    pair(hashed, ({ path, kind, hash }) => `${kind} ${hash} ${kept(path)}`)
    pair(timed, ({ path, kind, modified }) => `${kind} ${modified} ${kept(path)}`)
  }

  const open = new Set([...hashed].map(({ kind }) => kind))
  const unclear = [...free].filter(({ kind, hash }) => !hash && open.has(kind))
  const maybe = new Set([...unclear, ...files.filter(({ path }) => isMoving(path))].map(({ kind }) => kind))
  const lost = new Set([...hashed, ...timed].filter(({ kind }) => !maybe.has(kind)).map(({ path }) => path))
  return { movedTo, unclear: unclear.map(({ path }) => path), lost }
}
