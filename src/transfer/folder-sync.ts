import type { Health } from '../backends/open'
import type { Changes, Made, Row, Seen, Step } from '../domain/folder-agreed'
import type { Merge } from '../domain/folder-merge'
import type { Id } from '../domain/types'
import type { MediaTools } from '../media/tools'
import type { Quota } from '../platform/port'
import type { FolderDisk } from './folder-disk'
import type { Parts } from './purge'
import type { Schedule } from './reconcile'

import { sealedSize, roomIn } from '../backends/fkn'
import { readWhole } from '../backends/open'
import { agree, changesOf, isSame, placesOf } from '../domain/folder-agreed'
import { mergeFolder } from '../domain/folder-merge'
import { dirOf, isIn } from '../domain/folder-names'
import { errorCode, platformError } from '../platform/port'
import { bring } from './folder-bring'
import { nameOfError } from './folder-disk'
import { draftsOf } from './folder-drafts'
import { withHeld } from './policy'

/**
 * How a folder stands. `same` and `working` are the normal ones. `denied`: the browser has to be asked for it again. `gone`:
 * it is not where it was, or cannot be read. `other`: it is not the folder from before, or all that was in it is gone at
 * once. `full`: Drive has no room for what is new in it, and `disk-full`: its disk for what is new in Drive. `away`: Drive
 * itself cannot be reached.
 */
export type FolderStatus = 'same' | 'working' | 'denied' | 'gone' | 'other' | 'full' | 'disk-full' | 'away'

/**
 * What is not the same in the folder and in Drive. The browser refuses its `name`, its path has too great a `length` for the
 * system, it is `closed` as it cannot be opened or changed now, or something else `failed`. The last two are tried again.
 */
export type Skipped = { path: string, why: 'name' | 'length' | 'closed' | 'failed' }

/** `left` is how much is known to be done still. More can come once that is. Of what is `skipped` only the `first` are named. */
export type FolderState = { status: FolderStatus, left: number, skipped: { count: number, first: readonly Skipped[] } }

export type FolderSync = {
  /** Looks at the folder and at Drive now, and tries again what failed. */
  kick: () => void
  /** Resolves once nothing is under way. What waits for its time is not. */
  idle: () => Promise<void>
  /** Resolves once nothing touches the folder any more. */
  close: () => Promise<void>
}

/** Two looks this far apart have to agree on a file before anything is done about a change. */
const APART_MS = 2_000
const SOON_MS = 300
const EVERY_MS = 30_000
/** While there is enough to do, nobody asks what else there is before this. */
const BUSY_MS = 10_000
/** How many times as long as the last look took the next one waits at least. */
const PATIENCE = 10
const WIDTH = 4
const HASHERS = 2
const FIRST_RETRY_MS = 10_000
const LAST_RETRY_MS = 10 * 60_000
const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS
/** About as much as is stored in an hour of a file that a program changes all the time, and fetched in a day for one that cannot be written then. */
const MUCH_BYTES = 2 ** 30
const RATE_PAUSE_MS = 5 * 60_000
/** How many of the skipped ones are named, since every step tells all tabs how the folder stands. */
const NAMED = 100
const UNREADABLE = 'NotReadableError'
/** What the browser says of a file that it may not read or change now, because of its rights or of a program that uses it. */
const CLOSED: ReadonlySet<unknown> = new Set(['InvalidStateError', 'NoModificationAllowedError', UNREADABLE])

const timeout: Schedule = (run, ms) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}

type Look = Awaited<ReturnType<FolderDisk['look']>> & { number: number, began: number, ended: number }

/** The steps that change only what was agreed, and those that only tell Drive something. */
const NOTING: ReadonlySet<Step['do']> = new Set<Step['do']>(['note', 'noteDir', 'forget', 'forgetDir'])
const TELLING: ReadonlySet<Step['do']> = new Set<Step['do']>(['rename', 'renameDir', 'trash', 'trashDir', 'make', 'join'])

/** Those that need a place in the folder. */
const PLACING: ReadonlySet<Step['do']> = new Set<Step['do']>(['write', 'move', 'part', 'mkdir'])

const isBringing = (step: Step): step is Extract<Step, { do: 'take' | 'replace' }> => step.do === 'take' || step.do === 'replace'

/** What holds back many steps: uploads once those of an hour are used up, and what is written once the disk is full. */
const RATE = 'rate'
const DISK = 'disk'

/** What a step is known by once it has failed. A `part` gets another new name each time, which is why that is left out. */
const keyOf = (step: Step) => JSON.stringify([step.do, step.do === 'part' ? step.path : placesOf(step), 'seen' in step ? step.seen : null, 'content' in step ? step.content : null])
/** Where the file or the folder of a step is once it is done. */
const placeOf = (step: Step) => placesOf(step).at(-1) ?? ''
const keyOfHash = (path: string, seen: Seen | null | undefined) => JSON.stringify(['hash', path, seen])

const isInOrAbove = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)

/**
 * Keeps a folder on this device and Drive the same, see `mergeFolder`, for as long as it is open. Only one may do so for a
 * folder at a time. What was agreed is saved once Drive has stored its part, so whatever breaks off is found again.
 */
export const createFolderSync = (options: {
  parts: Parts
  disk: FolderDisk
  agreed: { rows: Map<string, Row>, dirs: Map<string, Id> }
  save: (changes: Changes) => Promise<void>
  media: Pick<MediaTools, 'hash' | 'describe'>
  health?: Health
  quota?: () => Quota | null
  refreshQuota?: () => Promise<void>
  onState?: (state: FolderState) => void
  /** Called with each file that came to Drive, for its small picture. */
  onBrought?: (contentId: Id, file: File) => void
  now?: () => number
  newId?: () => Id
  schedule?: Schedule
  deviceZone?: () => number
  random?: () => number
}): FolderSync => {
  const { parts, disk, agreed, media } = options
  const { library } = parts
  const now = options.now ?? Date.now
  const newId = options.newId ?? (() => crypto.randomUUID())
  const schedule = options.schedule ?? timeout
  const deviceZone = options.deviceZone ?? (() => -new Date(now()).getTimezoneOffset())
  const random = options.random ?? Math.random
  const abort = new AbortController()

  /** The newest look is the last. The first is the one it is compared with, if that is long enough before it. */
  let looks: Look[] = []
  let begun = 0
  /** How many looks had begun when a step ended at a place. What those saw there may be from before it. */
  const touched = new Map<string, number>()
  const hashes = new Map<string, Seen & { hash: string }>()
  const failures = new Map<string, { until: number, delay: number, isFull: boolean, isClosed: boolean, size: number }>()
  /** When the next version of a file may be stored, by its id in Drive. */
  const rests = new Map<Id, number>()
  /** Why the browser does not allow a step, by its key. Those are nothing that is left to do. */
  const refused = new Map<string, 'name' | 'length'>()
  let skipped: FolderState['skipped'] = { count: 0, first: [] }
  /** What was agreed, until it is kept on the device. */
  const unsaved: Changes = { rows: new Map(), dirs: new Map() }
  const running = new Map<Step, Promise<void>>()
  const hashing = new Map<string, Promise<void>>()
  let queue: Step[] = []
  /** Files that have to be hashed before it is clear what to do with them. */
  let unclear: string[] = []
  /** How many things failed and wait for their next try. */
  let held = 0
  let wrong: Exclude<FolderStatus, 'same' | 'working' | 'full' | 'disk-full'> | null = null
  let full: 'full' | 'disk-full' | null = null
  let isSettled = false
  let hasBrought = false
  let turn: Promise<void> | null = null
  let dueAt = 0
  /** When the last turn ended, and how long the look in it took. */
  let last = { ended: -Infinity, took: 0 }
  let stopTimer = () => {}
  let stopWatching: (() => void) | null = null
  let isClosed = false
  let told = ''

  const tell = () => {
    const left = queue.length + running.size + unclear.length + hashing.size + held
    const state: FolderState = { status: wrong ?? full ?? (left > 0 || !isSettled ? 'working' : 'same'), left, skipped }
    if (JSON.stringify(state) === told || isClosed) return
    told = JSON.stringify(state)
    options.onState?.(state)
  }

  const setTimer = () => {
    stopTimer()
    if (turn || isClosed) return
    const pause = Math.max(last.took * PATIENCE, queue.length > 0 ? BUSY_MS : 0)
    stopTimer = schedule(start, Math.max(0, dueAt - now(), last.ended + pause - now()))
  }

  /** Asks for a turn in `ms`, or sooner when one is due by then already. */
  const ask = (ms: number) => {
    dueAt = Math.min(dueAt, now() + ms)
    setTimer()
  }

  /** After something was done: only the next look tells whether that was all. */
  const lookAgain = () => {
    isSettled = false
    ask(SOON_MS)
  }

  /** Leaves something alone for a while, which is twice as long each time. */
  const hold = (key: string, { first = FIRST_RETRY_MS, most = LAST_RETRY_MS, isFull = false, isClosed = false, size = 0 } = {}) => {
    const before = failures.get(key)
    const delay = before ? Math.min(before.delay * 2, most) : first
    failures.set(key, { until: now() + delay, delay, isFull, isClosed, size: Math.min(before?.size ?? size, size) })
  }
  const sizeOf = (step: Step) => (step.do === 'write' ? library.view().contents.get(step.content)?.size ?? 0 : isBringing(step) ? step.seen.size : -1)
  const untilOf = (key: string) => failures.get(key)?.until ?? 0
  /** Until when nothing like it is tried. On a full disk that is any file as large as one that did not fit. */
  const pausedUntil = (step: Step) => (isBringing(step) ? untilOf(RATE) : step.do === 'write' && sizeOf(step) >= (failures.get(DISK)?.size ?? 0) ? untilOf(DISK) : 0)
  const heldUntil = (step: Step) => Math.max(untilOf(keyOf(step)), pausedUntil(step), step.do === 'replace' ? rests.get(step.row.node) ?? 0 : 0)

  const keep = async () => {
    const [rows, dirs] = [new Map(unsaved.rows), new Map(unsaved.dirs)]
    if (rows.size + dirs.size === 0) return
    await options.save({ rows, dirs })
    for (const [path, row] of rows) if (unsaved.rows.get(path) === row) unsaved.rows.delete(path)
    for (const [path, node] of dirs) if (unsaved.dirs.get(path) === node) unsaved.dirs.delete(path)
  }

  const settle = (done: readonly { step: Step, made: Made }[]) => {
    for (const { step, made } of done) {
      const { rows, dirs } = changesOf(agreed, step, made)
      agree(agreed, { rows, dirs })
      for (const [path, row] of rows) unsaved.rows.set(path, row)
      for (const [path, node] of dirs) unsaved.dirs.set(path, node)
    }
    return keep()
  }

  const hashOf = async (path: string, file: File, seen: Seen) => {
    const known = hashes.get(path)
    if (known && isSame(known, seen)) return known.hash
    // Only reading can fail here. The worker passes on no name, and Chrome calls it a network error where another program has the file open.
    const hash = await media.hash(file, abort.signal).catch((error: unknown) => {
      throw new DOMException(String(error), UNREADABLE)
    })
    hashes.set(path, { ...seen, hash })
    return hash
  }

  /** Does one step in the folder, or brings a file from it. `null` when something else is there by now. Tells how much it fetches. */
  const perform = async (step: Step, onFetch: (size: number) => void): Promise<Made | null> => {
    switch (step.do) {
      case 'write': {
        const view = library.view()
        const content = view.contents.get(step.content)
        if (!content) return null
        const { size, whole } = await readWhole(parts.backends(), withHeld(view, content), options.health)
        onFetch(size)
        const seen = await disk.write(step.path, step.seen, whole(), abort.signal)
        return seen && { row: { path: step.path, node: step.node, content: step.content, ...seen } }
      }
      case 'move': {
        const seen = await disk.move(step.row.path, step.row, step.to, abort.signal)
        return seen && { row: { ...step.row, ...seen, path: step.to } }
      }
      case 'part': return await disk.move(step.path, step.seen, step.to, abort.signal) && {}
      case 'drop': return await disk.remove(step.row.path, step.row) ? {} : null
      case 'mkdir':
        await disk.mkdir(step.path)
        return {}
      case 'rmdir': return await disk.rmdir(step.path) ? {} : null
      case 'take': case 'replace': {
        const path = step.do === 'take' ? step.path : step.row.path
        const file = await disk.read(path, step.seen)
        if (!file) return null
        const sha256 = await hashOf(path, file, step.seen)
        const room = (size: number) => {
          const quota = options.quota?.()
          if (quota && sealedSize(size) > roomIn(quota)) throw platformError('quota', 'This file does not fit.')
        }
        const isHere = (id: Id) => [...agreed.rows.values()].some(row => row.node === id)
        const row = await bring({ parts, media, now, newId, deviceZone, room, isHere, signal: abort.signal }, step, file, sha256)
        if (!row) return null
        hasBrought = true
        if (step.do === 'replace') rests.set(row.node, now() + Math.min(DAY_MS, HOUR_MS * row.size / MUCH_BYTES))
        options.onBrought?.(row.content, file)
        return { row }
      }
      default: return null
    }
  }

  /** Whether the browser has nothing of the name that a step is about, neither to make nor to show, or the step has too long a path for the system. */
  const isRefused = async (step: Step) => {
    const path = placeOf(step)
    const why = await disk.isRefused(path) ? 'name' : PLACING.has(step.do) && await disk.isTooLong(path, step.do === 'mkdir') ? 'length' : null
    if (why) refused.set(keyOf(step), why)
    return why !== null
  }

  const run = (step: Step) => {
    let fetched = 0
    const work = async () => {
      try {
        if (await isRefused(step)) return
        const made = await perform(step, size => {
          fetched = size
        })
        if (made && step.do === 'write' && sizeOf(step) >= (failures.get(DISK)?.size ?? 0)) failures.delete(DISK)
        if (made) return await settle([{ step, made }])
        hold(keyOf(step))
      } catch (error) {
        const code = errorCode(error)
        if (code === 'rate') hold(RATE, { first: RATE_PAUSE_MS, most: RATE_PAUSE_MS })
        const isDiskFull = step.do === 'write' && nameOfError(error) === 'QuotaExceededError'
        const most = Math.min(DAY_MS, Math.max(LAST_RETRY_MS, DAY_MS * fetched / MUCH_BYTES))
        hold(isDiskFull ? DISK : keyOf(step), { most, isFull: code === 'quota' || code === 'object-cap', isClosed: CLOSED.has(nameOfError(error)), size: sizeOf(step) })
      }
      held++
    }
    running.set(step, work().finally(() => {
      for (const path of placesOf(step)) touched.set(path, begun)
      running.delete(step)
      // What waited for these can go on now.
      if (queue.length === 0 && running.size === 0) lookAgain()
      pump()
    }))
  }

  const pump = () => {
    while (!isClosed && running.size < WIDTH) {
      const at = queue.findIndex(step => pausedUntil(step) <= now())
      const [step] = at < 0 ? [] : queue.splice(at, 1)
      if (!step) break
      run(step)
    }
    tell()
  }

  const learn = () => {
    while (!isClosed && hashing.size < HASHERS) {
      const path = unclear.shift()
      if (path === undefined) break
      const seen = looks.at(-1)?.files.get(path)
      const work = async () => {
        const file = seen && await disk.read(path, seen)
        if (file) await hashOf(path, file, seen)
      }
      hashing.set(path, work().catch((error: unknown) => {
        hold(keyOfHash(path, seen), { isClosed: CLOSED.has(nameOfError(error)) })
        held++
      }).finally(() => {
        hashing.delete(path)
        if (unclear.length === 0 && hashing.size === 0) lookAgain()
        learn()
      }))
    }
    tell()
  }

  /** Looks at the folder, and answers what is wrong with it if anything is. */
  const look = async (): Promise<typeof wrong> => {
    const [number, began] = [++begun, now()]
    // The browser tells nothing of a folder that it may not show, and stops where one goes away.
    stopWatching ??= disk.watch(() => ask(SOON_MS))
    try {
      const found = await disk.look()
      // Asked only now: one that is taken away in between has no mark, and all in it would look deleted.
      if (!await disk.isMarked()) return 'other'
      last = { ...last, took: now() - began }
      const earlier = looks.findLastIndex(each => began - each.ended >= APART_MS)
      looks = [...looks.slice(Math.max(0, earlier)), { ...found, number, began, ended: now() }]
      return null
    } catch (error) {
      stopWatching()
      stopWatching = null
      return nameOfError(error) === 'NotAllowedError' ? 'denied' : 'gone'
    }
  }

  const merge = () => {
    const [first, latest] = [looks[0], looks.at(-1)]
    if (!first || !latest) return null
    const before = latest.began - first.ended >= APART_MS ? first : undefined
    isSettled = true
    return mergeFolder(library.view(), latest, agreed, {
      isMoving: path => {
        const isStill = before !== undefined && (touched.get(path) ?? 0) < before.number
          && isSame(before.files.get(path), latest.files.get(path)) && before.dirs.has(path) === latest.dirs.has(path)
        isSettled &&= isStill
        return !isStill
      },
      isDeleted: library.isDeleted,
      hashOf: path => {
        const known = hashes.get(path)
        return known && isSame(known, latest.files.get(path)) ? known.hash : undefined
      },
      day: new Date(now()).toLocaleDateString('sv'),
    })
  }

  const whyOf = (key: string): Skipped['why'] | undefined => {
    const failed = failures.get(key)
    return refused.get(key) ?? (failed && (failed.isClosed ? 'closed' : 'failed'))
  }
  /** What Drive could not make the same. In `shut` are folders that look empty, as nobody may enter them. */
  const skippedIn = ({ steps, toHash }: Merge, shut: readonly string[]): FolderState['skipped'] => {
    const [first, latest] = [looks[0], looks.at(-1)]
    const all = new Map<string, Skipped['why']>([...shut].map(path => [path, 'closed']))
    const tried = [
      // A folder that stays because something is in it is no loss.
      ...steps.filter(step => step.do !== 'rmdir').map(step => ({ path: step.do === 'part' ? step.path : placeOf(step), why: whyOf(keyOf(step)) })),
      ...toHash.map(path => ({ path, why: whyOf(keyOfHash(path, latest?.files.get(path))) })),
    ]
    for (const { path, why } of tried) if (why) all.set(path, why)
    // One that is only now being saved or removed cannot be opened for a moment either.
    const unknown = [
      ...[...latest?.files ?? []].filter(([path, seen]) => !seen && first?.files.get(path) === null).map(([path]) => path),
      ...[...latest?.closed ?? []].filter(path => first?.closed.has(path)),
    ]
    for (const path of unknown) all.set(path, latest?.long.has(path) ? 'length' : 'closed')
    const paths = new Set(all.keys())
    const found = [...all].filter(([path]) => !isIn(paths, dirOf(path))).sort(([a], [b]) => a.localeCompare(b))
    return { count: found.length, first: found.slice(0, NAMED).map(([path, why]) => ({ path, why })) }
  }

  /** What is to do now. Without anything, Drive is not asked whether that is still so: the library tells when it hears more. */
  const plan = async () => {
    if (library.status() !== 'ready' || merge()?.steps.length) await library.sync()
    return library.status() === 'ready' ? merge() : null
  }

  const work = async () => {
    // Without a memory a file that is deleted here would come back, so nothing goes on until there is one.
    await keep()
    if (hasBrought || full === 'full') void options.refreshQuota?.().catch(() => {})
    hasBrought = false
    wrong = await look()
    const plans = wrong ? null : await plan()
    wrong ??= plans ? plans.isEmptied ? 'other' : null : 'away'
    if (wrong || !plans) {
      queue = []
      unclear = []
      held = 0
      return
    }
    const isBusy = (path: string) => [...running.keys()].some(step => placesOf(step).some(each => isInOrAbove(each, path)))
    const open = plans.steps.filter(step => !refused.has(keyOf(step)) && !placesOf(step).some(isBusy))
    const latest = looks.at(-1)
    const waiting = open.filter(step => step.do !== 'rmdir' && heldUntil(step) > now())
    const untils = [
      ...waiting.map(heldUntil),
      ...plans.toHash.map(path => untilOf(keyOfHash(path, latest?.files.get(path)))).filter(until => until > now()),
    ]
    held = untils.length
    for (const until of untils) ask(until - now())
    const isDiskFull = waiting.some(step => step.do === 'write' && pausedUntil(step) > now())
    full = waiting.some(step => failures.get(keyOf(step))?.isFull) ? 'full' : isDiskFull ? 'disk-full' : null
    unclear = plans.toHash.filter(path => !hashing.has(path) && untilOf(keyOfHash(path, latest?.files.get(path))) <= now())

    const due = open.filter(step => heldUntil(step) <= now())
    // Small files first, but in an order of its own on each computer, so that two do not bring the same one at once.
    queue = due.filter(step => !NOTING.has(step.do) && !TELLING.has(step.do))
      .map(step => ({ step, at: sizeOf(step) < 0 ? -1 : Math.log2(sizeOf(step) + 1) + random() * 4 }))
      .sort((a, b) => a.at - b.at).map(({ step }) => step)

    const noting = due.filter(step => NOTING.has(step.do))
    const telling: { step: Step, made: { node: Id } }[] = []
    const shut = new Map<string, boolean>()
    for (const step of due.filter(each => TELLING.has(each.do))) {
      // One whose name the browser shows no more is not deleted, and neither is what is in a folder that nobody may enter.
      if (step.do === 'trash' || step.do === 'trashDir') {
        const dir = dirOf(placesOf(step)[0] ?? '')
        if (!shut.has(dir)) shut.set(dir, await disk.isShut(dir))
        if (shut.get(dir) || await isRefused(step)) continue
      }
      telling.push({ step, made: { node: newId() } })
    }
    skipped = skippedIn(plans, [...shut].flatMap(([dir, isShut]) => (isShut ? [dir] : [])))
    if (!isSettled) ask(APART_MS)
    if (noting.length + telling.length > 0) lookAgain()
    await settle(noting.map(step => ({ step, made: {} })))
    if (telling.length === 0) return
    const view = library.view()
    await library.commit(telling.flatMap(({ step, made }) => draftsOf(view, step, { now: now(), id: made.node })))
    await settle(telling)
  }

  const start = () => {
    if (turn || isClosed) return
    dueAt = now() + EVERY_MS
    turn = work().catch(() => {
      isSettled = false
    }).finally(() => {
      turn = null
      last = { ...last, ended: now() }
      pump()
      learn()
      setTimer()
    })
  }

  let seen = library.view()
  const stopLibrary = library.subscribe(() => {
    if (library.view() === seen && wrong !== 'away') return
    seen = library.view()
    ask(SOON_MS)
  })
  const idle = async () => {
    while (turn || running.size > 0 || hashing.size > 0) await Promise.all([turn, ...running.values(), ...hashing.values()])
  }
  setTimer()

  return {
    kick: () => {
      failures.clear()
      ask(0)
    },
    idle,
    close: () => {
      isClosed = true
      abort.abort()
      stopTimer()
      stopLibrary()
      return idle().finally(() => stopWatching?.())
    },
  }
}
