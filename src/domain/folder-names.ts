import type { FileNode, Id, LibraryView, Node } from './types'

import { folded } from './name'
import { childrenOf } from './tree'
import { isFile } from './types'

export const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
export const dirOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')))
export const joined = (dir: string, name: string): string => (dir === '' ? name : `${dir}/${name}`)
/** The path that `path`, which is `dir` or in it, has once that folder is `to`. */
export const rebased = (path: string, dir: string, to: string): string => to + path.slice(dir.length)

/** The folders that `path` is in, the innermost first, without the root. */
export const dirsOf = (path: string): string[] => {
  const dirs: string[] = []
  for (let dir = dirOf(path); dir !== ''; dir = dirOf(dir)) dirs.push(dir)
  return dirs
}

/** Whether `path` or a folder that it is in is one of `paths`. */
export const isIn = (paths: ReadonlySet<string>, path: string): boolean =>
  paths.size > 0 && (paths.has('') || paths.has(path) || dirsOf(path).some(dir => paths.has(dir)))

const JUNK = new Set(['desktop.ini', 'thumbs.db'])
// What is being written, and what Windows opens by itself, which Chrome lets no page write.
const UNWRITTEN = /\.(?:crswap|crdownload|tmp|lnk|scf|url)$/

/** Whether a file or folder of this name stays out: hidden, unfinished, or one that only the system or an open program needs. */
export const isLeftAlone = (name: string): boolean => {
  const small = name.trimStart().toLowerCase()
  return small.startsWith('.') || small.startsWith('~$') || JUNK.has(small) || UNWRITTEN.test(small)
}

const RESERVED = /^(?:con|prn|aux|nul|clock\$|com\d|lpt\d)(?=\.|$)/i
/** Most disks take 255 bytes, and Chrome writes beside the file first, under a name that is 7 longer. */
const MAX_BYTES = 240

const bytesOf = (text: string) => new TextEncoder().encode(text).length

/** `name` with `mark` before its extension, cut before both where it is too long for a disk. */
const marked = (name: string, mark = ''): string => {
  const extension = /(?<=.)\.[^. ]{1,20}$/.exec(name)?.[0] ?? ''
  const stem = name.slice(0, name.length - extension.length)
  if (3 * (name.length + mark.length) <= MAX_BYTES) return stem + mark + extension
  let kept = ''
  let room = MAX_BYTES - bytesOf(mark + extension)
  for (const char of stem) {
    room -= bytesOf(char)
    if (room < 0) return kept.trimEnd() + mark + extension
    kept += char
  }
  return stem + mark + extension
}

/**
 * `name` as Chrome lets a page write it to a disk, whatever the system. It does not even show a page the files whose names
 * have one of these characters, which was measured in Chrome 145.
 */
export const diskName = (name: string): string => {
  const cleaned = marked(name.toWellFormed().replace(/["*/:<>?\\|\p{Cc}\p{Cf}\p{Noncharacter_Code_Point}]|^~|~$/gu, '_').replace(/^\s+|[\s.]+$/g, ''))
  return cleaned === '' ? 'unnamed' : RESERVED.test(cleaned) ? `_${cleaned}` : cleaned
}

/** The first of `name (2).ext`, `name (3).ext` and so on that is free. */
export const numbered = (name: string, isTaken: (name: string) => boolean): string => {
  for (let count = 2; ; count++) {
    const next = marked(name, ` (${count})`)
    if (!isTaken(next)) return next
  }
}

/** Whether `name` is one that `numbered` gives for `plain`. */
const isNumbered = (name: string, plain: string): boolean => {
  const count = / \((\d+)\)(?:\.[^. ]{1,20})?$/.exec(name)?.[1]
  return count !== undefined && folded(name) === folded(marked(plain, ` (${count})`))
}

/** What a file that is kept beside another version of it is called. */
export const conflictName = (name: string, day: string, isTaken: (name: string) => boolean): string => {
  const plain = marked(name, ` (conflict ${day})`)
  return isTaken(plain) ? numbered(plain, isTaken) : plain
}

/** The places that Drive's files and folders have in a folder on a disk. */
export type Places = {
  files: ReadonlyMap<Id, string>
  /** Every folder of Drive by its id. Those of one name are the same folder there, but for two that a disk holds already. */
  dirs: ReadonlyMap<Id, string>
  /** The same by path: the folder of Drive that new files at a path go into comes first, and `null` is the root. */
  nodesAt: ReadonlyMap<string, readonly (Id | null)[]>
}

const isPlaced = (node: Node) => node.trashedAt === null && !isLeftAlone(node.name) && !isLeftAlone(diskName(node.name))

/**
 * Where every live file and folder of Drive belongs in a folder on a disk. Drive takes any name, and several files of one
 * name in a folder, while a disk may ignore case. So one of them gets the name, and the others a number. `now` says where
 * each one is already: there it keeps its name while only the case of the letters or their Unicode form differs from Drive's.
 */
export const placesIn = (view: LibraryView, now: ReadonlyMap<Id, string>): Places => {
  const files = new Map<Id, string>()
  const dirs = new Map<Id, string>()
  const nodesAt = new Map<string, readonly (Id | null)[]>([['', [null]]])
  /** The name that a node has in the folder `dir` of the disk already. */
  const nameIn = (dir: string, { id }: Node) => {
    const path = now.get(id)
    return path !== undefined && dirOf(path) === dir ? nameOf(path) : ''
  }
  // Some disks take longer names than others, so a file that has its own there is not called anything else.
  const isPlain = (name: string, node: Node) => name === node.name || [node.name, diskName(node.name)].some(each => folded(each) === folded(name))

  const walk = (dir: string) => {
    const nodes = (nodesAt.get(dir) ?? []).flatMap(id => childrenOf(view, id)).filter(isPlaced)
    const taken = new Set<string>()
    const isTaken = (name: string) => taken.has(folded(name))
    for (const alike of Map.groupBy(nodes.filter(node => !isFile(node)), ({ name }) => folded(diskName(name))).values()) {
      const byName = Map.groupBy(alike, node => (isPlain(nameIn(dir, node), node) ? nameIn(dir, node) : ''))
      const others = byName.get('') ?? []
      byName.delete('')
      if (byName.size === 0 && others[0]) byName.set(diskName(others[0].name), [])
      for (const [at, [name, there]] of [...byName].entries()) {
        const path = joined(dir, name)
        const ids = [...there, ...(at === 0 ? others : [])].map(({ id }) => id)
        taken.add(folded(name))
        nodesAt.set(path, ids)
        for (const id of ids) dirs.set(id, path)
        walk(path)
      }
    }
    // One that has its own name there keeps it, also beside one that differs in case alone, where the disk can hold both.
    const ranked = nodes.filter(isFile).map((node: FileNode) => {
      const has = nameIn(dir, node)
      return { node, has, rank: isPlain(has, node) && !isTaken(has) ? 0 : isNumbered(has, diskName(node.name)) ? 1 : 2 }
    })
    for (const { node, has, rank } of ranked.sort((a, b) => a.rank - b.rank)) {
      const plain = diskName(node.name)
      const name = rank === 0 ? has : !isTaken(plain) ? plain : rank === 1 && !isTaken(has) ? has : numbered(plain, isTaken)
      taken.add(folded(name))
      files.set(node.id, joined(dir, name))
    }
  }
  walk('')
  return { files, dirs, nodesAt }
}
