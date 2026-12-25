// Drive, and computers that each keep a folder like it, as plain values: what `mergeFolder` decides is done here at once and
// with the same looks before each step that the engine takes, so that it can be tried in thousands of orders.
import type { Agreed, FolderNow, Made, Row, Seen, Step } from '../../src/domain/folder-agreed'
import type { Merge } from '../../src/domain/folder-merge'
import type { Draft, Op } from '../../src/domain/ops'
import type { Id, LibraryView, Node } from '../../src/domain/types'
import type { Held } from '../../src/transfer/folder-drafts'
import type { Longest } from '../fake/disk'

import { createClock } from '../../src/domain/clock'
import { agree, changesOf, isSame, placesOf } from '../../src/domain/folder-agreed'
import { mergeFolder } from '../../src/domain/folder-merge'
import { dirOf, dirsOf, isIn, nameOf, placesIn } from '../../src/domain/folder-names'
import { apply, emptyRegisters } from '../../src/domain/merge'
import { folded } from '../../src/domain/name'
import { entityKey } from '../../src/domain/ops'
import { childrenOf, isTrashed, subtreeOf } from '../../src/domain/tree'
import { isFile } from '../../src/domain/types'
import { emptyView, project } from '../../src/domain/view'
import { draftsOf, driveName, nextId } from '../../src/transfer/folder-drafts'
import { newFile, newFolder } from '../../src/transfer/plan'
import { isLeaving, leave } from '../../src/transfer/policy'
import { createDisk } from '../fake/disk'

const DAY = '2026-12-24'

/** Somebody who has Drive open. `content` stores bytes, and answers the drafts that make a content of them. */
export type Member = {
  view: () => LibraryView
  sync: () => Promise<void> | void
  commit: (drafts: readonly Draft[]) => void
  content: (bytes: string, id?: Id) => Held
}

const pathsIn = (view: LibraryView) => {
  const { files, dirs } = placesIn(view, new Map())
  return { files, dirs }
}

/** A person at Drive's own page. Paths are the ones that a folder without numbers would show. */
export const createPage = (me: Member, { now, newId }: { now: () => number, newId: () => Id }) => {
  const idAt = (path: string): Id => {
    const { files, dirs } = pathsIn(me.view())
    const found = [...files, ...dirs].find(([, at]) => at === path)
    if (!found) throw new Error(`Drive has nothing at ${path}, only ${[...files.values()].join(', ')}`)
    return found[0]
  }
  const folder = (path: string): Id | null => {
    if (path === '') return null
    const there = [...pathsIn(me.view()).dirs].find(([, at]) => at === path)
    if (there) return there[0]
    const parent = folder(dirOf(path))
    const id = newId()
    me.commit(newFolder(id, nameOf(path), parent, now()))
    return id
  }
  const of = (id: Id) => {
    const node = me.view().nodes.get(id)
    if (!node) throw new Error(`${id} is gone`)
    return { node, e: isFile(node) ? 'file' as const : 'folder' as const }
  }
  return {
    ...me,
    idAt,
    folder,
    put: (path: string, bytes: string) => {
      const { contentId, drafts } = me.content(bytes)
      const id = newId()
      me.commit([...drafts, ...newFile({ id, contentId, name: nameOf(path), parentId: folder(dirOf(path)), modifiedAt: now(), addedAt: now() })])
      return id
    },
    /** What another computer that keeps a folder like Drive does with a file that was changed there. */
    edit: (path: string, bytes: string) => {
      const { node } = of(idAt(path))
      if (!isFile(node)) throw new Error('not a file')
      const { contentId, drafts } = me.content(bytes, nextId(node.contentId, newId, () => false))
      me.commit([...drafts, { e: 'file', id: node.id, g: 'body', v: { contentId, modifiedAt: now() } }, leave(node.contentId)])
      return node.id
    },
    rename: (path: string, name: string) => {
      const { node: { id }, e } = of(idAt(path))
      me.commit([{ e, id, g: 'name', v: name }])
    },
    move: (path: string, into: string) => {
      const { node: { id }, e } = of(idAt(path))
      me.commit([{ e, id, g: 'parent', v: folder(into) }])
    },
    trash: (path: string) => {
      const { node: { id }, e } = of(idAt(path))
      me.commit([{ e, id, g: 'trash', v: now() }])
      return id
    },
    restore: (id: Id) => me.commit([{ e: of(id).e, id, g: 'trash', v: null }]),
    deleteForGood: (id: Id): Promise<void> | void => {
      const ids = subtreeOf(me.view(), [id])
      const contents = ids.flatMap(each => {
        const { node } = of(each)
        return isFile(node) ? [node.contentId] : []
      })
      me.commit(ids.map(each => ({ e: of(each).e, id: each, g: 'dead', v: true })))
      const used = new Set([...me.view().nodes.values()].flatMap(node => (isFile(node) ? [node.contentId] : [])))
      me.commit(contents.filter(each => !used.has(each)).map(each => ({ e: 'content', id: each, g: 'dead', v: true })))
    },
  }
}

export type Page = ReturnType<typeof createPage>

export const createWorld = ({ next = () => 0.5 }: { next?: () => number } = {}) => {
  const cloud: Op[] = []
  /** The bytes of every content that was ever stored. */
  const stored = new Map<Id, string>()
  let time = Date.UTC(2026, 11, 24)
  let made = 0
  const now = () => (time += 1000)
  // Neither in the order they are made nor by who makes them.
  const newId = () => `${Math.floor(next() * 1e9).toString(36).padStart(6, '0')}-${++made}`

  /** Somebody who has Drive open, and sees what others did only once they ask. */
  const member = (name: string) => {
    const registers = emptyRegisters()
    const clock = createClock(name)
    let view = emptyView()
    let read = 0
    const absorb = (ops: readonly Op[]) => {
      for (const { s } of ops) clock.observe(s)
      view = project(view, registers, apply(registers, ops))
    }
    const content = (bytes: string, id = newId()): Held => {
      stored.set(id, bytes)
      return { contentId: id, drafts: [
        { e: 'content', id, g: 'blob', v: { size: bytes.length, mime: 'text/plain', key: `key of ${id}`, sha256: `sha of ${bytes}` } },
        { e: 'content', id, g: 'replica', k: 'fkn', v: { locator: `at ${id}`, encrypted: true, storedSize: bytes.length } },
      ] }
    }
    return {
      view: () => view,
      content,
      sync: () => {
        absorb(cloud.slice(read))
        read = cloud.length
      },
      commit: (drafts: readonly Draft[]) => {
        const ops = drafts.map(draft => ({ ...draft, s: clock.next(now()) }) as Op)
        absorb(ops)
        cloud.push(...ops)
      },
      isDeleted: (id: Id) => (['file', 'folder', 'content'] as const).some(e => registers.dead.has(entityKey({ e, id }))),
    }
  }
  const web = (name = 'web00000') => createPage(member(name), { now, newId })

  /** Every live file of Drive by path, and those in the trash by name. */
  const inDrive = (view: LibraryView) => {
    const { files } = pathsIn(view)
    const bytesOf = (id: Id) => {
      const node = view.nodes.get(id)
      return node && isFile(node) && view.contents.has(node.contentId) ? stored.get(node.contentId) ?? 'NO BYTES' : 'NO CONTENT'
    }
    return {
      live: new Map([...files].map(([id, path]) => [path, bytesOf(id)])),
      trash: [...view.nodes.values()].filter(node => isFile(node) && isTrashed(view, node.id)).map(node => bytesOf(node.id)),
    }
  }

  /** A computer with a folder that is kept like Drive, on a disk that ignores the case of names unless told otherwise. */
  const computer = (name: string, { knowsCase = false, longest }: { knowsCase?: boolean, longest?: Longest } = {}) => {
    const me = member(name)
    const disk = createDisk({ now, knowsCase, longest })
    const { files, dirs, spelled, place, unreadable, closed, isTooLong } = disk
    const agreed = { rows: new Map<string, Row>(), dirs: new Map<string, Id>() } satisfies Agreed
    const hashes = new Map<string, Seen & { hash: string }>()
    let before: FolderNow | null = null
    let looked: FolderNow | null = null

    const seenAt = (path: string): Seen | null | undefined => {
      const file = files.get(spelled(path) ?? '')
      return file && (isIn(unreadable, path) || isTooLong(path) ? null : { size: file.bytes.length, modified: file.modified })
    }

    const look = (): FolderNow => {
      const isClosed = (dir: string) => closed.has(dir) || isTooLong(dir, true)
      const isHidden = (path: string) => dirsOf(path).some(isClosed)
      return {
        files: new Map([...files.keys()].filter(path => !isHidden(path)).map(path => [path, seenAt(path) ?? null])),
        dirs: new Set([...dirs].filter(path => !isHidden(path))),
        closed: new Set([...closed, ...[...dirs].filter(path => !isHidden(path) && isClosed(path))]),
      }
    }

    const merge = (now: FolderNow): Merge => {
      const hashOf = (path: string) => {
        const known = hashes.get(path)
        return known && isSame(known, now.files.get(path)) ? known.hash : undefined
      }
      const isMoving = (path: string) => before === null || !isSame(before.files.get(path), now.files.get(path)) || before.dirs.has(path) !== now.dirs.has(path)
      return mergeFolder(me.view(), now, agreed, { hashOf, isMoving, isDeleted: me.isDeleted, day: DAY })
    }

    const rowAt = (path: string, node: Id, content: Id): Row => {
      const seen = seenAt(path)
      if (!seen) throw new Error(`nothing at ${path}`)
      return { path, node, content, ...seen }
    }

    /** What was stored for a step while others went on. */
    const stores = (step: Step): Held | undefined => {
      if (step.do !== 'take' && step.do !== 'replace') return undefined
      const path = step.do === 'take' ? step.path : step.row.path
      const bytes = files.get(path)?.bytes
      if (bytes === undefined || !isSame(seenAt(path), step.seen)) return undefined
      if (step.do === 'replace') return me.content(bytes, nextId(step.row.content, newId, me.isDeleted))
      const there = [...me.view().contents.values()].find(each => stored.get(each.id) === bytes && !isLeaving(each))
      return there ? { contentId: there.id, drafts: [] } : me.content(bytes)
    }

    /** Does a step unless what it is about has changed since, as the engine looks right before each. Answers whether it did. */
    const run = (step: Step, held?: Held, isUnaware = false): boolean => {
      const done = (result: Made = {}) => {
        agree(agreed, changesOf(agreed, step, result))
        return true
      }
      const isFree = (path: string) => spelled(path) === undefined && dirsOf(path).every(dir => !files.has(spelled(dir) ?? ''))
      const isAsSeen = (path: string, seen: Seen) => files.has(path) && isSame(seenAt(path), seen)
      switch (step.do) {
        case 'write': {
          const { path, node, content, seen } = step
          const bytes = me.view().contents.has(content) ? stored.get(content) : undefined
          if (bytes === undefined || (seen ? !isAsSeen(path, seen) : !isFree(path))) return false
          place(path, { bytes, modified: now() })
          return done({ row: rowAt(path, node, content) })
        }
        case 'move': {
          const { row, to } = step
          const file = files.get(row.path)
          if (!file || !isAsSeen(row.path, row) || !isFree(to)) return false
          files.delete(row.path)
          place(to, file)
          return done({ row: rowAt(to, row.node, row.content) })
        }
        case 'part': {
          const { path, seen, to } = step
          const file = files.get(path)
          if (!file || !isAsSeen(path, seen) || !isFree(to)) return false
          files.delete(path)
          place(to, file)
          return done()
        }
        case 'drop':
          if (!isAsSeen(step.row.path, step.row)) return false
          files.delete(step.row.path)
          return done()
        case 'mkdir':
          if ([step.path, ...dirsOf(step.path)].some(path => files.has(spelled(path) ?? ''))) return false
          disk.mkdir(step.path)
          return done()
        case 'rmdir':
          if ([...files.keys(), ...dirs].some(path => path.startsWith(`${step.path}/`))) return false
          dirs.delete(step.path)
          return done()
        case 'take': case 'replace': {
          if (!held) return false
          // What was stored may have taken an hour, so Drive is read again right before.
          if (!isUnaware) me.sync()
          const view = me.view()
          const same = view.contents.get(held.contentId)
          if (held.drafts.length === 0 && (!same || isLeaving(same))) return false
          if (step.do === 'take' && step.into !== null && (!view.nodes.has(step.into) || isTrashed(view, step.into))) return false
          const path = step.do === 'take' ? step.path : step.row.path
          const isLikeIt = (node: Node) => isFile(node) && node.trashedAt === null && node.name === driveName(path) && stored.get(node.contentId) === stored.get(held.contentId)
          const alike = step.do === 'take' ? childrenOf(view, step.into).filter(isLikeIt) : []
          if (alike.length > 0 && !alike.some(({ id }) => [...agreed.rows.values()].some(row => row.node === id))) return false
          const file = step.do === 'replace' ? view.nodes.get(step.row.node) : undefined
          if (step.do === 'replace' && (!file || !isFile(file) || file.contentId !== step.row.content || isTrashed(view, file.id))) return false
          const id = newId()
          me.commit(draftsOf(view, step, { now: now(), id, held }))
          return done({ row: { path, node: step.do === 'take' ? id : step.row.node, content: held.contentId, ...step.seen } })
        }
        default: {
          const id = newId()
          me.commit(draftsOf(me.view(), step, { now: now(), id }))
          return done({ node: id })
        }
      }
    }

    /** Looks at the folder and at Drive, and answers what is to do. Who is `isHasty` has hashed only some of the files that need it. */
    const plan = (isHasty = false): Merge => {
      const now = look()
      before = looked
      looked = now
      me.sync()
      let merged = merge(now)
      for (let asked = 0; asked < (isHasty ? 1 : 5) && merged.toHash.length > 0; asked++) {
        for (const path of merged.toHash) {
          const [file, seen] = [files.get(path), now.files.get(path)]
          if (file && seen && !(isHasty && next() < 0.5)) hashes.set(path, { ...seen, hash: `sha of ${file.bytes}` })
        }
        merged = merge(now)
      }
      if (merged.toHash.length > 0 && !isHasty) throw new Error(`asks for the same hashes again: ${merged.toHash.join(', ')}`)
      merged = { ...merged, steps: merged.steps.filter(step => !(['write', 'move', 'part', 'mkdir'].includes(step.do) && isTooLong(placesOf(step).at(-1) ?? '', step.do === 'mkdir'))) }
      // They run side by side, and Chrome moves a file over another one without a word.
      const onDisk = merged.steps.filter(step => ['write', 'move', 'drop', 'part', 'mkdir', 'rmdir', 'take', 'replace'].includes(step.do))
      const at = Map.groupBy(onDisk.flatMap(step => placesOf(step).map(path => ({ path, step }))), ({ path }) => (knowsCase ? path : folded(path)))
      for (const [path, steps] of at) if (steps.length > 1 && steps.some(({ step }) => 'to' in step || step.do === 'write' || step.do === 'mkdir')) throw new Error(`two steps at ${path}: ${JSON.stringify(steps)}`)
      return merged
    }

    return {
      ...disk,
      folder: disk,
      name,
      view: me.view,
      disk: () => new Map([...files].map(([path, { bytes }]) => [path, bytes])),
      dirs: () => [...dirs].sort(),
      agreed,
      plan,
      stores,
      run,
      /** Does a step in the moment in which another computer does one too, which it does not hear of any more. */
      runUnaware: (step: Step, held?: Held) => run(step, held, true),
      /** Looks and does what follows until nothing is left, and answers all steps that were done. */
      settle: (rounds = 40): Step[] => {
        const all: Step[] = []
        for (let round = 0, still = 0; still < 2; round++) {
          if (round === rounds) throw new Error(`${name} never comes to an end: ${JSON.stringify(all.slice(-6))}`)
          const { steps } = plan()
          still = steps.length === 0 ? still + 1 : 0
          for (const step of steps) if (run(step, stores(step))) all.push(step)
        }
        return all
      },
    }
  }

  return { web, computer, member, inDrive, stored }
}
