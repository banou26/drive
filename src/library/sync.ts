import type { Covers, Op } from '../domain/ops'
import type { FileEntry } from '../platform/port'
import type { DecodeError } from './codec'
import type { LibraryState, LibraryStatus } from './state'

import { FORMAT_VERSION, LOG_PREFIX, parseSegmentPath, ROOT_PATH, SNAP_PREFIX } from '../domain/ops'
import { errorCode, platformError } from '../platform/port'
import { decodeRoot, decodeSegment, decodeSnapshot, encodeRoot } from './codec'
import { absorb, raiseCovers, setStatus } from './state'

export type Listing = Map<string, FileEntry>
export type SyncOnceOptions = { initialList?: () => Promise<FileEntry[] | null>, onListing?: (listing: Listing) => void }

type LoadedRoot = { libraryId: string, stamp: string | null } | null
type LoadedSnapshot = { path: string, covers: Covers, ops: readonly Op[] }
type LoadedSegment = { path: string, ops: readonly Op[] }
type LoadedSegments = { loaded: LoadedSegment[], missing: string[] }

const PASSES = 3
const READERS = 50
/** So many segments a long job stores before its next snapshot, and so many a start reads beside the snapshots. */
export const LONG_JOB_SEGMENTS = 100

// A malformed file is treated as a newer one: this build cannot read it, and must not write over or around it.
const UNSUPPORTED = new Error('The library holds a file this version cannot read.')

export const decoded = <T>(value: T | DecodeError): T => {
  if (value === 'corrupt' || value === 'unsupported') throw UNSUPPORTED
  return value as T
}

// Every started item settles before the first failure is thrown, so nothing lands after the caller moved on.
export const pool = async <T>(items: readonly T[], width: number, run: (item: T) => Promise<void>) => {
  let next = 0
  const failures: unknown[] = []
  const worker = async () => {
    while (failures.length === 0 && next < items.length) {
      const item = items[next++] as T
      await run(item).catch((error: unknown) => {
        failures.push(error)
      })
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker))
  if (failures.length > 0) throw failures[0]
}

const settleAll = async <const T extends readonly Promise<unknown>[]>(
  tasks: T,
): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> => {
  const settled = await Promise.allSettled(tasks)
  const values: unknown[] = []
  for (const result of settled) {
    if (result.status === 'rejected') throw result.reason
    values.push(result.value)
  }
  return values as { -readonly [K in keyof T]: Awaited<T[K]> }
}

// The root is read again whenever its listed stamp moves, so two devices that both created it settle on the stored one.
const fetchRoot = async (state: LibraryState, listing: Listing): Promise<LoadedRoot> => {
  const entry = listing.get(ROOT_PATH)
  if (!entry) {
    await state.files.write(ROOT_PATH, encodeRoot({ v: FORMAT_VERSION, libraryId: crypto.randomUUID() }))
  } else if (state.libraryId !== null && entry.updatedAt === state.rootStamp) {
    return null
  }
  const root = decoded(decodeRoot(await state.files.read(ROOT_PATH)))
  return { libraryId: root.libraryId, stamp: entry?.updatedAt ?? null }
}

const fetchSnapshots = async (state: LibraryState, wanted: readonly string[]): Promise<LoadedSnapshot[]> => {
  const loaded: LoadedSnapshot[] = []
  await pool(wanted, READERS, async path => {
    const snapshot = decoded(await decodeSnapshot(await state.files.read(path)))
    loaded.push({ path, covers: snapshot.covers, ops: snapshot.ops })
  })
  return loaded
}

const coversAfter = (base: Covers, snapshots: readonly LoadedSnapshot[]): Covers => {
  const next: Covers = { ...base }
  for (const snapshot of snapshots) {
    for (const [writer, seq] of Object.entries(snapshot.covers)) {
      next[writer] = Math.max(next[writer] ?? 0, seq)
    }
  }
  return next
}

const uncoveredSegments = (state: LibraryState, listing: Listing, covers: Covers = state.loadedCovers): string[] =>
  [...listing.keys()].filter(path => {
    const segment = path.startsWith(LOG_PREFIX) ? parseSegmentPath(path) : null
    return segment !== null && segment.writer !== state.writer && !state.appliedPaths.has(path)
      && segment.seq > (covers[segment.writer] ?? 0)
  })

const fetchSegments = async (
  state: LibraryState,
  wanted: readonly string[],
  allowNotFound = false,
): Promise<LoadedSegments> => {
  const loaded: LoadedSegment[] = []
  const missing: string[] = []
  await pool(wanted, READERS, async path => {
    try {
      const bytes = await state.files.read(path)
      loaded.push({ path, ops: decoded(await decodeSegment(bytes)).ops })
    } catch (error) {
      if (allowNotFound && errorCode(error) === 'not-found') {
        missing.push(path)
        return
      }
      throw error
    }
  })
  return { loaded, missing }
}

const statusOf = (error: unknown): LibraryStatus => {
  if (error === UNSUPPORTED) return 'unsupported'
  const code = errorCode(error)
  if (code === 'not-connected') return 'signed-out'
  return code === 'locked' || code === 'retired' ? code : 'unreachable'
}

/** Reads what other writers stored, in up to three passes, and answers the last listing or `null` on failure. */
export const syncOnce = async (
  state: LibraryState,
  adopt: (libraryId: string) => void,
  options: SyncOnceOptions = {},
): Promise<Listing | null> => {
  for (let pass = 1; ; pass++) {
    try {
      const entries = (pass === 1 && options.initialList ? await options.initialList() : null) ?? await state.files.list()
      const listing: Listing = new Map(entries.map(entry => [entry.path, entry]))
      options.onListing?.(listing)
      const wantedSnapshots = [...listing.keys()].filter(path => path.startsWith(SNAP_PREFIX) && !state.snapshots.has(path))
      const wantedSegments = uncoveredSegments(state, listing)

      let loadedRoot: LoadedRoot = null
      let loadedSnapshots: LoadedSnapshot[] = []
      let loadedSegments: LoadedSegments

      if (wantedSnapshots.length === 0) {
        ;[loadedRoot, loadedSegments] = await settleAll([fetchRoot(state, listing), fetchSegments(state, wantedSegments)])
      } else if (wantedSegments.length <= LONG_JOB_SEGMENTS) {
        ;[loadedRoot, loadedSnapshots, loadedSegments] = await settleAll([
          fetchRoot(state, listing),
          fetchSnapshots(state, wantedSnapshots),
          fetchSegments(state, wantedSegments, true),
        ])
        const mergedCovers = coversAfter(state.loadedCovers, loadedSnapshots)
        for (const path of loadedSegments.missing) {
          const segment = parseSegmentPath(path)
          if (!segment || segment.seq > (mergedCovers[segment.writer] ?? 0)) {
            throw platformError('not-found', `Missing segment ${path}.`)
          }
        }
      } else {
        ;[loadedRoot, loadedSnapshots] = await settleAll([fetchRoot(state, listing), fetchSnapshots(state, wantedSnapshots)])
        const mergedCovers = coversAfter(state.loadedCovers, loadedSnapshots)
        loadedSegments = await fetchSegments(state, uncoveredSegments(state, listing, mergedCovers))
      }

      // Apply nothing until every read settles and root/cover checks pass, so a bad root or retry leaves state intact.
      for (const path of state.snapshots.keys()) if (!listing.has(path)) state.snapshots.delete(path)
      for (const path of state.appliedPaths) if (!listing.has(path)) state.appliedPaths.delete(path)
      if (loadedRoot) {
        state.rootStamp = loadedRoot.stamp
        adopt(loadedRoot.libraryId)
      }
      const ops: Op[] = []
      for (const snapshot of loadedSnapshots) {
        for (const op of snapshot.ops) ops.push(op)
        raiseCovers(state, snapshot.covers)
        state.snapshots.set(snapshot.path, snapshot.covers)
      }
      for (const segment of loadedSegments.loaded) {
        for (const op of segment.ops) ops.push(op)
        state.appliedPaths.add(segment.path)
      }
      if (ops.length > 0) absorb(state, ops)
      setStatus(state, 'ready')
      return listing
    } catch (error) {
      if (errorCode(error) === 'not-found' && pass < PASSES) continue
      setStatus(state, statusOf(error))
      return null
    }
  }
}
