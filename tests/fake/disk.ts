import { dirOf, dirsOf, joined, nameOf, rebased } from '../../src/domain/folder-names'
import { folded } from '../../src/domain/name'

/** `raw` is what a page wrote, which is no text at times, and `size` what the file says of itself where it is not that of its bytes. A program is one that can be run. */
export type OnDisk = { bytes: string, modified: number, raw?: Blob, size?: number, isProgram?: boolean }

/** The most characters that the path of a file and of a folder can have. */
export type Longest = { file: number, dir: number }

/** A folder on a disk, in memory, and what people do in it with their own programs. */
export const createDisk = ({ now = Date.now, knowsCase = true, longest, files: first = {} }: { now?: () => number, knowsCase?: boolean, longest?: Longest, files?: Record<string, string> } = {}) => {
  const files = new Map<string, OnDisk>()
  const dirs = new Set<string>()
  const same = (path: string) => (knowsCase ? path : folded(path))
  const isInIt = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`)
  /** The path as the disk spells what is there. */
  const spelled = (path: string): string | undefined => (files.has(path) || dirs.has(path) ? path : [...files.keys(), ...dirs].find(each => same(each) === same(path)))
  const mkdir = (path: string): string => {
    if (path === '') return ''
    const there = spelled(path)
    if (there !== undefined) {
      if (!dirs.has(there)) throw new Error(`${there} is a file`)
      return there
    }
    const real = joined(mkdir(dirOf(path)), nameOf(path))
    dirs.add(real)
    return real
  }
  const place = (path: string, file: OnDisk) => {
    const dir = mkdir(dirOf(path))
    const there = spelled(path)
    if (there !== undefined && dirs.has(there)) throw new Error(`${there} is a folder`)
    files.set(there ?? joined(dir, nameOf(path)), file)
  }
  const remove = (path: string) => {
    for (const each of [...files.keys()]) if (isInIt(each, path)) files.delete(each)
    for (const each of [...dirs]) if (isInIt(each, path)) dirs.delete(each)
  }
  const rename = (path: string, to: string) => {
    const there = spelled(to)
    if (there !== undefined && there !== path) throw new Error(`${there} is there`)
    const moved = [...files].filter(([each]) => isInIt(each, path))
    const movedDirs = [...dirs].filter(each => isInIt(each, path))
    remove(path)
    const real = joined(mkdir(dirOf(to)), nameOf(to))
    for (const each of movedDirs) dirs.add(rebased(each, path, real))
    for (const [each, file] of moved) files.set(rebased(each, path, real), file)
  }
  const write = (path: string, bytes: string) => place(path, { bytes, modified: now() })
  for (const [path, bytes] of Object.entries(first)) write(path, bytes)
  return {
    files,
    dirs,
    /** Whether a path is too long to be opened, or that of a folder it is in. Programs can make such ones all the same. */
    isTooLong: (path: string, isDir = false): boolean =>
      longest !== undefined && (path.length > (isDir ? longest.dir : longest.file) || dirsOf(path).some(dir => dir.length > longest.dir)),
    spelled,
    place,
    write,
    mkdir,
    remove,
    rename,
    /** Files that cannot be read, and folders whose content nobody may see. */
    unreadable: new Set<string>(),
    closed: new Set<string>(),
    /** Folders that may be listed but not entered. A browser shows them as empty. */
    shut: new Set<string>(),
    /** Files that a program has open on Windows, and whether others may read them meanwhile. Nobody else replaces, moves or removes one. */
    held: new Map<string, boolean>(),
  }
}

export type Disk = ReturnType<typeof createDisk>
