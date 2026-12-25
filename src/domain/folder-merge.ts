import type { Agreed, FolderNow, Row, Seen, Step } from './folder-agreed'
import type { FileNode, Id, LibraryView } from './types'

import { isSame } from './folder-agreed'
import { findHidden, findMoved } from './folder-moved'
import { conflictName, dirOf, dirsOf, diskName, isIn, joined, nameOf, numbered, placesIn } from './folder-names'
import { folded } from './name'
import { subtreeOf } from './tree'
import { isFile } from './types'

export type Merge = {
  /** They touch no place twice, so their order does not matter. What waits for one of them comes with the next merge. */
  steps: Step[]
  /** Files of the folder whose SHA-256 has to be known before it is clear what to do with them. */
  toHash: string[]
  /** All that was there is gone at once: this may not be the folder from before. */
  isEmptied: boolean
}

type Options = {
  /** The SHA-256 of what lies at a path now, where it is known. */
  hashOf: (path: string) => string | undefined
  /** Whether the last two looks at the folder differ there, so that something may still be going on. */
  isMoving: (path: string) => boolean
  /** Whether a file, a folder or a content was deleted for good. One that is merely not in the view may be missing by mistake. */
  isDeleted: (id: Id) => boolean
  /** The day in the name of a file that is kept beside another version, like `2026-12-24`. */
  day: string
}

/** With this many files or fewer in a folder, a person deletes all of them one by one. */
const FEW = 3

/** The steps that make room for no other. */
const ADDING: ReadonlySet<Step['do']> = new Set<Step['do']>(['write', 'mkdir', 'take', 'replace', 'make'])

const isOneName = (a: string, b: string) => a.normalize('NFC') === b.normalize('NFC')

/** `path` without the number that one of several files of a name has. */
const unnumbered = (path: string) => joined(dirOf(path), nameOf(path).replace(/ \(\d+\)(?=\.[^. ]{1,20}$|$)/, ''))

/** Each folder with the items whose paths are in it, at any depth. */
const byDir = <T>(items: readonly T[], pathOf: (item: T) => string): Map<string, T[]> => {
  const found = new Map<string, T[]>()
  for (const item of items) {
    for (const dir of dirsOf(pathOf(item))) {
      const inside = found.get(dir)
      if (inside) inside.push(item)
      else found.set(dir, [item])
    }
  }
  return found
}

/**
 * What to do so that the folder and Drive hold the same, at most one step for each place. It is asked again once those are
 * done, until there is none. A change counts more than a deletion, and where both sides changed a file both are kept.
 */
export const mergeFolder = (view: LibraryView, now: FolderNow, agreed: Agreed, { hashOf, isMoving, isDeleted, day }: Options): Merge => {
  const steps: Step[] = []
  const toHash = new Set<string>()
  const { files, dirs, closed } = now
  const { rows } = agreed
  // Where one of them was agreed at two places, that which is on the disk counts.
  const agreedDirs = [...agreed.dirs].sort(([a], [b]) => Number(dirs.has(a)) - Number(dirs.has(b)))
  const places = placesIn(view, new Map([...agreedDirs.map(([path, node]) => [node, path] as const), ...[...rows.values()].map(({ node, path }) => [node, path] as const)]))
  const rowOf = new Map([...rows.values()].map(row => [row.node, row]))
  const all = [...files.keys(), ...dirs]
  const holding = new Set(all.map(dirOf))
  // A disk that holds two names which differ in case alone tells them apart. Any other is taken for one that does not.
  const isExact = new Set(all.map(folded)).size < all.length
  const spelling = (path: string) => (isExact ? path : folded(path))
  const onDisk = new Map(all.map(path => [spelling(path), path]))

  const isClosed = (path: string) => isIn(closed, path)
  const isUnknown = (id: Id) => !view.nodes.has(id) && !view.contents.has(id) && !isDeleted(id)
  const fileOf = (id: Id): FileNode | null => {
    const node = places.files.has(id) ? view.nodes.get(id) : undefined
    return node && isFile(node) ? node : null
  }
  /**
   * Whether the version that was agreed on at `row` was replaced by somebody who did not know it. Whoever replaces one marks
   * it as leaving, and so does whoever deletes it for good.
   */
  const isUnseen = ({ node: id, content }: Row) => {
    const node = view.nodes.get(id)
    const old = node && isFile(node) && node.contentId === content ? undefined : view.contents.get(content)
    return old !== undefined && !old.omitted?.includes('leaving')
  }
  // One that is gone keeps its place until it is clear what became of it.
  const taken = new Set([...onDisk.keys(), ...[...rows.keys()].map(spelling)])
  /** Takes `path` for one step, unless something is there, or a file where a folder has to be for it. Two folders of Drive can be one on the disk. */
  const claims = (path: string) => {
    const isFree = !taken.has(spelling(path)) && !isClosed(path) && dirsOf(path).every(dir => !files.has(onDisk.get(spelling(dir)) ?? ''))
    if (isFree) taken.add(spelling(path))
    return isFree
  }
  let wanted: Set<string> | null = null
  /** Whether a name in `dir` is no new one: something has it there, or a file of Drive is about to. */
  const isTakenIn = (dir: string) => (name: string) => {
    wanted ??= new Set([...places.files.values(), ...places.nodesAt.keys()].map(spelling))
    const path = spelling(joined(dir, name))
    return taken.has(path) || wanted.has(path)
  }

  /** Whether the bytes at `path` are those of a content, `null` until they are hashed. */
  const isContent = (path: string, seen: Seen, contentId: Id): boolean | null => {
    const content = view.contents.get(contentId)
    if (!content?.sha256 || content.size !== seen.size) return false
    const hash = hashOf(path)
    if (hash === undefined) toHash.add(path)
    return hash === undefined ? null : hash === content.sha256
  }

  /** The folder of Drive that is `dir` on the disk, `undefined` while it is not made. */
  const nodeAt = (dir: string): Id | null | undefined => {
    const known = agreed.dirs.get(dir)
    return known !== undefined && places.dirs.has(known) ? known : places.nodesAt.get(dir)?.[0]
  }
  /** What a step says of the folder that something moved into: nothing when it stays in its own. */
  const intoOf = (was: string, path: string): { into?: Id | null } | null => {
    if (dirOf(was) === dirOf(path)) return {}
    const into = nodeAt(dirOf(path))
    return into === undefined ? null : { into }
  }

  // A file that is gone may be one of the new files, under another name or in another folder.
  const fresh = [...files].filter(([path]) => !rows.has(path) && !isClosed(path))
  const readable = [...rows.values()].filter(({ path }) => !isClosed(dirOf(path)))
  const gone = readable.filter(({ path }) => !files.has(path))
  const { movedTo, unclear, lost } = findMoved(gone, fresh, { hashOf, isMoving, shaOf: ({ content }) => view.contents.get(content)?.sha256 })
  for (const path of unclear) toHash.add(path)
  const arrived = new Set(movedTo.values())
  /** What was never to be opened is in a folder that both know, and says nothing about what is gone. */
  const isInNew = (path: string) => dirOf(path) !== '' && !agreed.dirs.has(dirOf(path))
  const hidden = findHidden(
    lost,
    [...agreed.dirs.keys()].filter(path => !dirs.has(path) && !isClosed(path)),
    fresh.flatMap(([path, seen]) => (seen === null && isInNew(path) ? [path] : [])),
    [...closed].filter(isInNew),
  )
  /** Folders that are gone, of which only files that are not clear yet tell whether a new one is the same. */
  const open = new Set(gone.filter(({ path }) => !movedTo.has(path) && !lost.has(path)).flatMap(({ path }) => dirsOf(path)).filter(dir => !dirs.has(dir)))
  /** Whether a file is gone for sure: not on its way, nor its folder, and no new file is one that it could be. */
  const isGone = ({ path }: Row) => lost.has(path) && !hidden.has(path) && !isIn(open, path)

  if (gone.length > FEW && gone.length === readable.length && movedTo.size + hidden.size === 0) return { steps, toHash: [...toHash], isEmptied: gone.every(isGone) }

  /** What moved into a folder that Drive does not have yet, or no more. */
  const homeless: string[] = []
  // Folders that are gone or came as a whole. What is in one of them waits for the next merge.
  const settled = new Set<string>()
  const isSettled = (path: string) => isIn(settled, path)
  const goneIn = byDir(gone, ({ path }) => path)
  const newDirs = [...dirs].filter(path => !agreed.dirs.has(path) && !isMoving(path) && !isClosed(path)).sort((a, b) => a.length - b.length)
  const newDirSet = new Set(newDirs)
  const newByCase = new Map(newDirs.map(path => [folded(path), path]))
  const emptyNewIn = Map.groupBy(newDirs.filter(path => !holding.has(path)), dirOf)
  /** The new folder that has at least half of the files that were in `dir`, or one that cannot be opened, or that is it by its name or for lack of any other. */
  const newPlaceOf = (dir: string): string | undefined => {
    const inside = goneIn.get(dir) ?? []
    const votes = Map.groupBy(inside, ({ path }) => {
      const [to, rest] = [movedTo.get(path) ?? hidden.get(path) ?? '', path.slice(dir.length)]
      return to.endsWith(rest) ? to.slice(0, -rest.length) : ''
    })
    const [most] = [...votes].filter(([path, from]) => newDirSet.has(path) && (from.length * 2 >= inside.length || from.some(row => hidden.has(row.path)))).sort(([, a], [, b]) => b.length - a.length)
    const beside = emptyNewIn.get(dirOf(dir)) ?? []
    return most?.[0] ?? newByCase.get(folded(dir)) ?? (inside.length === 0 && beside.length === 1 ? beside[0] : undefined)
  }
  for (const [dir, node] of [...agreed.dirs].sort(([a], [b]) => a.length - b.length)) {
    if (dirs.has(dir) || isClosed(dir) || isMoving(dir) || isSettled(dir)) continue
    if (isUnknown(node)) {
      settled.add(dir)
      continue
    }
    const nodes = (places.nodesAt.get(dir) ?? []).filter(id => id !== null)
    const isOurs = nodes.includes(node)
    const to = newPlaceOf(dir)
    if (to !== undefined && !isSettled(to)) {
      const into = intoOf(dir, to)
      // Where Drive moved the folder too, its place counts, and the files go there one by one.
      if (!isOurs || isOneName(to, dir)) steps.push({ do: 'noteDir', path: to, node, was: dir })
      else if (into) steps.push({ do: 'renameDir', path: to, was: dir, nodes, ...into })
      else homeless.push(to)
      settled.add(dir).add(to)
      continue
    }
    const isAllGone = subtreeOf(view, nodes).every(id => {
      const file = fileOf(id)
      const row = rowOf.get(id)
      return !file || (row !== undefined && row.path.startsWith(`${dir}/`) && isGone(row) && file.contentId === row.content)
    })
    if (isOurs && isAllGone) {
      steps.push({ do: 'trashDir', path: dir, nodes })
      settled.add(dir)
    } else if (isOurs && agreed.dirs.has(onDisk.get(spelling(dir)) ?? '')) {
      // Of two folders whose names differ in case alone one is left, which is both.
      steps.push({ do: 'forgetDir', path: dir })
    }
  }

  const part = (path: string, seen: Seen) => {
    const to = joined(dirOf(path), conflictName(nameOf(path), day, isTakenIn(dirOf(path))))
    taken.add(spelling(to))
    steps.push({ do: 'part', path, seen, to })
  }

  /** Files whose place in Drive is not free yet. */
  const waiting: { row: Row, to: string }[] = []
  /** New files that are where Drive has moved another one to, and hold the same. */
  const copies = new Set<string>()
  for (const row of readable) {
    const { path } = row
    const seen = files.get(path)
    if (seen === null || isSettled(path) || isUnknown(row.node)) continue
    const file = fileOf(row.node)
    const to = places.files.get(row.node)
    if (seen === undefined) {
      const at = movedTo.get(path)
      const found = at === undefined ? undefined : files.get(at)
      if (at !== undefined && found) {
        const into = intoOf(path, at)
        const moved = { ...row, ...found, path: at }
        if (isSettled(at)) continue
        if (!file || to !== path || isOneName(at, path)) steps.push({ do: 'note', row: moved, was: path })
        else if (into) steps.push({ do: 'rename', row: moved, was: path, ...into })
        else homeless.push(at)
      } else if (isGone(row)) {
        steps.push(file?.contentId === row.content && to === path ? { do: 'trash', row } : { do: 'forget', path })
      }
      continue
    }
    if (!isSame(seen, row) && isMoving(path)) continue
    const isKept = isSame(seen, row) || isContent(path, seen, row.content)
    if (isKept === null) continue
    if (isKept && !isSame(seen, row)) steps.push({ do: 'note', row: { ...row, ...seen } })
    else if (!file || to === undefined) steps.push(isKept && !isUnseen(row) ? { do: 'drop', row } : { do: 'forget', path })
    // One whose bytes Drive has lost gets them from here again.
    else if (isDeleted(file.contentId)) steps.push({ do: 'replace', row: { ...row, content: file.contentId }, seen })
    else if (file.contentId === row.content) {
      const there = to === path ? undefined : onDisk.get(spelling(to))
      const copy = there === undefined || rows.has(there) || isMoving(there) ? undefined : files.get(there)
      if (!isKept) {
        steps.push({ do: 'replace', row, seen })
      } else if (there !== undefined && copy && isContent(there, copy, row.content)) {
        steps.push({ do: 'drop', row })
        copies.add(there)
      } else if (to !== path && claims(to)) {
        steps.push({ do: 'move', row, to })
      } else if (to !== path) {
        waiting.push({ row, to })
      }
    } else if (!isUnknown(row.content) && !isUnknown(file.contentId)) {
      const isTheirs = isContent(path, seen, file.contentId)
      if (isTheirs) steps.push({ do: 'note', row: { ...row, ...seen, content: file.contentId } })
      else if (isTheirs === false && (!isKept || isUnseen(row))) part(path, seen)
      else if (isTheirs === false) steps.push({ do: 'write', path, node: file.id, content: file.contentId, seen })
    }
  }

  const missing = new Map([...places.files].filter(([id]) => !rowOf.has(id)).map(([id, path]) => [spelling(path), { id, path }]))
  const namesakes = Map.groupBy(missing.values(), ({ path }) => spelling(unnumbered(path)))
  const contentOf = (id: Id) => fileOf(id)?.contentId ?? ''
  /** What is at a place of Drive that no agreed file has: another file, or one that is clear only later. */
  const others: { path: string, seen: Seen, there: Id | undefined }[] = []
  for (const [path, seen] of fresh) {
    if (seen === null || arrived.has(path)) continue
    const there = missing.get(spelling(path))
    missing.delete(spelling(path))
    if (isSettled(path) || isMoving(path) || copies.has(path)) continue
    // Of several files with this name in Drive it is the one that holds the same, whichever of them has the name here.
    const called = (namesakes.get(spelling(path)) ?? []).filter(({ id }) => folded(diskName(fileOf(id)?.name ?? '')) === folded(nameOf(path)))
    const same = [...(there ? [there] : []), ...called].find(({ id }) => !rowOf.has(id) && isContent(path, seen, contentOf(id)))
    if (same) {
      const row = { path, node: same.id, content: contentOf(same.id), ...seen }
      steps.push({ do: 'note', row })
      rowOf.set(same.id, row)
      missing.delete(spelling(same.path))
    } else {
      others.push({ path, seen, there: there?.id })
    }
  }
  for (const { path, seen, there } of others) {
    if (toHash.has(path)) continue
    const into = nodeAt(dirOf(path))
    if (there === undefined && into !== undefined) steps.push({ do: 'take', path, seen, into })
    else if (there !== undefined && isDeleted(contentOf(there))) steps.push({ do: 'replace', row: { path, node: there, content: contentOf(there), ...seen }, seen })
    else if (there !== undefined) part(path, seen)
  }

  /** The row of the file that has the name of a missing one here, and its bytes. */
  const twinOf = ({ id, path }: { id: Id, path: string }): Row | undefined => {
    const [node, plain] = [fileOf(id), unnumbered(path)]
    const row = plain === path ? undefined : rows.get(onDisk.get(spelling(plain)) ?? '')
    const twin = row && fileOf(row.node)
    if (!node || !row || !twin || folded(twin.name) !== folded(node.name) || twin.contentId !== row.content || !isSame(files.get(row.path), row)) return undefined
    const [mine, theirs] = [view.contents.get(twin.contentId), view.contents.get(node.contentId)]
    return mine === theirs || (mine?.sha256 !== undefined && mine.sha256 === theirs?.sha256 && mine.size === theirs.size) ? row : undefined
  }
  const left = new Set<string>()
  for (const each of [...missing.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const row = twinOf(each)
    if (row) {
      // Two computers that took one file at the same moment made two of it. Both keep the one with the smaller id.
      const twin = view.nodes.get(row.node)
      const isPlain = twin && !twin.starred && twin.sharedAt === null
      if (isPlain && each.id < row.node && !left.has(row.path)) steps.push({ do: 'join', row: { ...row, node: each.id, content: fileOf(each.id)?.contentId ?? '' }, leaves: row.node })
      left.add(row.path)
    } else {
      const content = fileOf(each.id)?.contentId ?? ''
      if (view.contents.has(content) && !isSettled(each.path) && claims(each.path)) steps.push({ do: 'write', path: each.path, node: each.id, content, seen: null })
    }
  }

  const noted = new Set<string>()
  for (const [path, [node]] of places.nodesAt) {
    if (!node || agreed.dirs.has(path) || isSettled(path) || isClosed(path)) continue
    const there = onDisk.get(spelling(path))
    if (there !== undefined && dirs.has(there) && !agreed.dirs.has(there)) {
      steps.push({ do: 'noteDir', path: there, node })
      noted.add(there)
    } else if (claims(path)) {
      steps.push({ do: 'mkdir', path, node })
    }
  }
  const make = (path: string) => {
    const into = nodeAt(dirOf(path))
    if (into !== undefined) steps.push({ do: 'make', path, into })
  }
  // One of them may be a folder that was renamed, which only its files tell once they are hashed.
  const [filesIn, unclearIn] = [byDir(fresh, ([path]) => path), byDir(unclear, path => path)]
  const isUnclear = (dir: string) => (unclearIn.get(dir)?.length ?? 0) * 4 >= (filesIn.get(dir)?.length ?? 1)
  for (const path of newDirs) if (!noted.has(path) && !isSettled(path) && !isUnclear(path)) make(path)

  const free = new Map([...places.nodesAt].filter(([path]) => !dirs.has(path)).map(([path, [node]]) => [folded(path), node]))
  const growing = new Set([...fresh.map(([path]) => path).filter(path => !arrived.has(path)), ...newDirs, ...homeless].flatMap(dirsOf))
  for (const [path, node] of agreed.dirs) {
    if (places.dirs.get(node) === path || isSettled(path) || isClosed(path) || isMoving(path) || isUnknown(node)) continue
    // Another folder of Drive can have the name by now, perhaps in another case.
    const again = places.nodesAt.get(path)?.[0] ?? free.get(folded(path))
    if (again === node) continue
    if (again) steps.push({ do: 'noteDir', path, node: again })
    else if (!dirs.has(path)) steps.push({ do: 'forgetDir', path })
    else if (!holding.has(path)) steps.push({ do: 'rmdir', path })
    else if (!places.dirs.has(node) && growing.has(path)) make(path)
  }

  // Files can want each other's places, or that of the folder they are in. When nothing else makes room, one steps aside.
  const inTheWay = new Set(waiting.flatMap(({ to }) => {
    const [there, above] = [onDisk.get(spelling(to)), dirsOf(to).map(dir => onDisk.get(spelling(dir)) ?? '').filter(path => files.has(path))]
    return there === undefined ? above : [there, ...above]
  }))
  const [aside] = waiting.flatMap(({ row, to }) => {
    const thing = [row.path, ...dirsOf(row.path)].find(path => inTheWay.has(path))
    return thing === undefined ? [] : [{ row, to: joined(dirOf(thing), numbered(nameOf(to), isTakenIn(dirOf(thing)))) }]
  })
  if (aside && steps.every(step => ADDING.has(step.do))) steps.push({ do: 'move', ...aside })
  return { steps, toHash: [...toHash], isEmptied: false }
}
