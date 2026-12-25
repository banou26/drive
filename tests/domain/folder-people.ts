// People who change files in folders on their computers and at Drive's own page, in random order, and an account of which
// versions have to be left in the end: all that nobody replaced or deleted while they saw it.
import type { Agreed } from '../../src/domain/folder-agreed'
import type { Id, LibraryView } from '../../src/domain/types'
import type { Disk, OnDisk } from '../fake/disk'
import type { drawing } from '../transfer/random'
import type { Page } from './folder-rig'

import { dirsOf, isLeftAlone, placesIn } from '../../src/domain/folder-names'
import { folded } from '../../src/domain/name'
import { isTrashed, subtreeOf } from '../../src/domain/tree'
import { isFile } from '../../src/domain/types'
import { isLeaving } from '../../src/transfer/policy'

const DIRS = ['', 'trip', 'trip/old', 'Trip', 'work']
const NAMES = ['a.txt', 'b.py', 'A.txt', 'c']

/** A computer with a folder, and what that and Drive last agreed on. */
export type Computer = { name: string, folder: Disk, agreed: Agreed }

export const createPeople = ({ web, computers, textOf, isAnyoneElse = true, next, pick }: {
  web: Page
  computers: readonly Computer[]
  /** The bytes of a content that was ever stored. */
  textOf: (contentId: Id) => string | undefined
  /**
   * Whether files change in Drive as if by one more computer. One keeps its own version in its folder when another came
   * first, and this one has no folder, so it may do so only where nothing comes between what it stores and all others.
   */
  isAnyoneElse?: boolean
} & Pick<ReturnType<typeof drawing>, 'next' | 'pick'>) => {
  const log: string[] = []
  /** The versions that nobody has replaced or deleted. */
  const alive = new Set<string>()
  /** Those that a person wrote over, which no folder that comes back from the trash asks for again. */
  const replaced = new Set<string>()
  /** Those that came back from a backup. Where else such a one lies, somebody may have replaced it. */
  const again = new Set<string>()
  /** Those in whose place a person put an older one. */
  const under = new Set<string>()
  /** Those that somebody replaced elsewhere. Who brings one back may not have heard of that, and nor may the computer. */
  const elsewhere = new Set<string>()
  /** The files of Drive in which a person wrote over or removed a version while there was another one that had it too. */
  const given = new Set<string>()
  /** When each version was made. */
  const madeAt = new Map<string, number>()
  /** All that a person ever wrote in a folder, with its time, as a backup of that computer has it. */
  const backups = new Map(computers.map(({ name }) => [name, [] as { path: string, file: OnDisk }[]]))
  let version = 0
  /** Of few lengths, so that the size alone does not tell one from another. */
  const bytes = () => {
    const text = `v${++version}`.padEnd(5 + (version % 2), '.')
    alive.add(text)
    return text
  }
  const placeOf = () => {
    const [dir, name] = [pick(DIRS), pick(NAMES)]
    return dir === '' ? name : `${dir}/${name}`
  }
  const inFile = (id: Id) => {
    const node = web.view().nodes.get(id)
    return node && isFile(node) ? textOf(node.contentId) ?? '' : ''
  }
  const seenIn = ({ files }: Disk) => [...files].filter(([path]) => !path.split('/').some(isLeftAlone))

  /** One person does something in the folder of a computer. */
  const atComputer = ({ name, folder, agreed }: Computer) => {
    const files = seenIn(folder)
    const all = [...files.map(([path]) => path), ...[...folder.dirs].filter(path => !isLeftAlone(path))]
    const what = pick(['write', 'write', 'write', 'remove', 'rename', 'rename', 'mkdir', 'bring back'] as const)
    const backup = backups.get(name) ?? []
    /** What a person no longer wants of what is at `path`, unless it is somewhere else in the folder too. */
    const leaves = (path: string) => {
      const [out, stay] = [new Set<string>(), new Set<string>()]
      for (const [each, { bytes: text }] of files) {
        const row = agreed.rows.get(each)
        const copy = row && textOf(row.content) === text ? `${row.node} ${text}` : ''
        const isOut = each === path || each.startsWith(`${path}/`)
        if (isOut) out.add(text)
        // Whoever removes what Drive puts aside wants it no more, though it can be at its old place still.
        else if (!given.has(copy) && !path.includes('(conflict ')) stay.add(text)
        if (isOut && copy !== '') given.add(copy)
      }
      for (const text of out) {
        if (!stay.has(text) || again.has(text)) alive.delete(text)
        if (what === 'write') replaced.add(text)
      }
    }
    try {
      if (what === 'write') {
        const path = files.length > 0 && next() < 0.5 ? pick(files)[0] : placeOf()
        const old = folder.spelled(path)
        const text = bytes()
        try {
          folder.write(path, text)
        } catch (error) {
          alive.delete(text)
          throw error
        }
        if (old !== undefined) leaves(old)
        const file = folder.files.get(folder.spelled(path) ?? '')
        if (file) backup.push({ path, file: { ...file } })
        madeAt.set(text, file?.modified ?? 0)
        log.push(`${name} writes ${path} ${text}`)
      } else if (what === 'bring back') {
        if (backup.length === 0) return
        const { path, file } = pick(backup)
        const old = folder.files.get(folder.spelled(path) ?? '')
        const isAgreed = (text: string) => [...agreed.rows.values()].some(({ content }) => textOf(content) === text)
        folder.place(path, { ...file })
        log.push(`${name} brings back ${path} ${file.bytes}`)
        // One that Drive does not have yet is gone, as nobody but this person ever had it.
        if (old && !isAgreed(old.bytes) && !seenIn(folder).some(([, each]) => each.bytes === old.bytes)) alive.delete(old.bytes)
        // One that is agreed on still was not away, or only moves.
        if (isAgreed(file.bytes) || elsewhere.has(file.bytes)) return
        alive.add(file.bytes)
        again.add(file.bytes)
        replaced.delete(file.bytes)
      } else if (what === 'mkdir') {
        const path = pick(DIRS.slice(1))
        folder.mkdir(path)
        log.push(`${name} makes ${path}`)
      } else if (all.length > 0) {
        const path = pick(all)
        if (what === 'remove') {
          leaves(path)
          folder.remove(path)
          log.push(`${name} removes ${path}`)
        } else {
          const to = placeOf()
          if (to.startsWith(`${path}/`)) return
          folder.rename(path, to)
          log.push(`${name} renames ${path} to ${to}`)
        }
      }
    } catch {}
  }

  /** A version that a person took out of a folder, where another file has its place since: that is a change of it, unless that one is older. */
  const noteChanges = () => {
    for (const { agreed, folder } of computers) {
      const texts = new Set(seenIn(folder).map(([, file]) => file.bytes))
      for (const { path, content } of agreed.rows.values()) {
        const text = textOf(content) ?? ''
        const there = folder.files.get(folder.spelled(path) ?? '')
        if (texts.has(text) || !there) continue
        if (there.modified < (madeAt.get(text) ?? 0)) {
          under.add(text)
          continue
        }
        alive.delete(text)
        replaced.add(text)
      }
    }
  }

  const noteTime = (text: string, id: Id) => {
    const node = web.view().nodes.get(id)
    if (node && isFile(node)) madeAt.set(text, node.modifiedAt)
  }

  /** One person does something at Drive's own page, which may have heard of the last changes or not. */
  const atWeb = async () => {
    if (next() < 0.7) await web.sync()
    const { files, dirs } = placesIn(web.view(), new Map())
    const live = [...files.keys()]
    const what = pick(['put', ...(isAnyoneElse ? ['edit', 'edit'] as const : []), 'rename', 'move', 'trash', 'restore', 'purge'] as const)
    if (what === 'put') {
      const [path, text] = [placeOf(), bytes()]
      noteTime(text, web.put(path, text))
      log.push(`web puts ${path} ${text}`)
    } else if (what === 'restore' || what === 'purge') {
      await web.sync()
      const trashed = [...web.view().nodes.values()].filter(node => node.trashedAt !== null)
      if (trashed.length === 0) return
      const { id, name } = pick(trashed)
      const inside = subtreeOf(web.view(), [id])
      if (what === 'purge') {
        for (const each of inside) alive.delete(inFile(each))
        await web.deleteForGood(id)
      } else {
        web.restore(id)
        const texts = inside.filter(each => !isTrashed(web.view(), each)).map(inFile)
        for (const text of texts) if (text !== '' && !replaced.has(text)) alive.add(text)
      }
      log.push(`web ${what}s ${name}`)
    } else if (live.length > 0) {
      const id = what === 'edit' ? pick(live) : pick([...live, ...dirs.keys()])
      const path = files.get(id) ?? dirs.get(id) ?? ''
      if (what === 'edit') {
        await web.sync()
        const at = placesIn(web.view(), new Map()).files.get(id)
        if (at === undefined) return
        alive.delete(inFile(id))
        replaced.add(inFile(id))
        elsewhere.add(inFile(id))
        const text = bytes()
        noteTime(text, web.edit(at, text))
        log.push(`web edits ${at} ${text}`)
      } else if (what === 'trash') {
        for (const each of subtreeOf(web.view(), [web.idAt(path)])) alive.delete(inFile(each))
        web.trash(path)
        log.push(`web trashes ${path}`)
      } else if (what === 'rename') {
        const name = pick(NAMES)
        web.rename(path, name)
        log.push(`web renames ${path} to ${name}`)
      } else {
        const into = pick(DIRS)
        if (into === path || into.startsWith(`${path}/`)) return
        web.move(path, into)
        log.push(`web moves ${path} into ${into}/`)
      }
    }
  }

  /** What is wrong once everybody has gone home: versions that are nowhere, and folders that are not like Drive. */
  const failures = (view: LibraryView): string[] => {
    const inDrive = (node: Id) => {
      const file = view.nodes.get(node)
      return file && isFile(file) && view.contents.has(file.contentId) ? textOf(file.contentId) : undefined
    }
    const kept = new Set([...view.nodes.keys()].map(inDrive))
    // One that another computer replaced without having seen it waits in Drive for its own, where an older one has its place by now.
    const waiting = new Set([...view.contents.values()].filter(content => !isLeaving(content)).map(({ id }) => textOf(id)).filter(text => under.has(text ?? '')))
    // Nobody but the person's own programs can open these.
    const unopened = new Set(computers.flatMap(({ folder }) => seenIn(folder).filter(([path]) => folder.isTooLong(path)).map(([, file]) => file.bytes)))
    const lost = [...alive].filter(text => !kept.has(text) && !waiting.has(text) && !unopened.has(text)).map(text => `${text} is lost`)
    return [...lost, ...computers.flatMap(({ name, folder, agreed }) => {
      const now = [...[...agreed.rows.values()].map(({ node, path }) => [node, path] as const), ...[...agreed.dirs].map(([path, node]) => [node, path] as const)]
      const { files, dirs } = placesIn(view, new Map(now))
      // What has too long a path stays out, and where Drive gave it one it stays where it was. Nothing else can have the name of such a one then, nor of a folder it is in.
      const stays = new Set([...seenIn(folder).map(([path]) => path), ...folder.dirs].filter(path => folder.isTooLong(path, folder.dirs.has(path))))
      const isAmong = (paths: Iterable<string>, path: string) => [...paths].some(each => folded(each) === folded(path))
      const isOut = (path: string, isDir = false) =>
        folder.isTooLong(path, isDir) || [path, ...dirsOf(path)].some(each => isAmong(stays, each)) || (!isDir && isAmong([...stays].flatMap(dirsOf), path))
      for (let before = -1; before < stays.size;) {
        before = stays.size
        for (const { node, path } of agreed.rows.values()) if ((files.get(node) ?? path) !== path && isOut(files.get(node) ?? '')) stays.add(path)
      }
      const isThere = (id: Id, path: string) => agreed.rows.get(path)?.node === id
      const wanted = new Map([...files].filter(([id, path]) => isThere(id, path) || !isOut(path)).map(([id, path]) => [path, inDrive(id)]))
      const has = new Map(seenIn(folder).filter(([path]) => !stays.has(path)).map(([path, file]) => [path, file.bytes]))
      const apart = new Set([...stays, ...[...files.values()].filter(each => isOut(each)), ...[...dirs.values()].filter(each => isOut(each, true))].flatMap(dirsOf))
      // Of two files with one name and the same bytes a folder has one.
      for (const [path, text] of wanted) {
        const plain = path.replace(/ \(\d+\)(?=\.\w+$|$)/, '')
        if (plain !== path && !has.has(path) && [...wanted].some(([each, other]) => folded(each) === folded(plain) && other === text)) wanted.delete(path)
      }
      const [a, b] = [wanted, has].map(each => JSON.stringify([...each].toSorted(([one], [other]) => (one < other ? -1 : 1))))
      const [dirsWanted, dirsThere] = [[...new Set(dirs.values())], [...folder.dirs].filter(path => !isLeftAlone(path))]
        .map(each => JSON.stringify(each.filter(path => !isOut(path, true) && !apart.has(path)).toSorted()))
      return [...(a === b ? [] : [`${name} has ${b}, not ${a}`]), ...(dirsWanted === dirsThere ? [] : [`${name} has the folders ${dirsThere}, not ${dirsWanted}`])]
    })]
  }

  return { log, atComputer, atWeb, noteChanges, failures }
}
