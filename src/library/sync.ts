import type { FileEntry } from '../platform/port'
import type { DecodeError } from './codec'
import type { LibraryState, LibraryStatus } from './state'

import { FORMAT_VERSION, LOG_PREFIX, parseSegmentPath, ROOT_PATH, SNAP_PREFIX } from '../domain/ops'
import { errorCode, platformError } from '../platform/port'
import { decodeRoot, decodeSegment, decodeSnapshot, encodeRoot } from './codec'
import { absorb, raiseCovers, setStatus } from './state'

export type Listing = Map<string, FileEntry>
export type SyncOnceOptions = { initialList?: () => Promise<FileEntry[]>, onListing?: (listing: Listing) => void }

const PASSES = 3
const READERS = 16
const PARALLEL_SEGMENT_LIMIT = 8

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

// The root is read again whenever its listed stamp moves, so two devices that both created it settle on the stored one.
const readRoot = async (state: LibraryState, listing: Listing, adopt: (libraryId: string) => void) => {
  const entry = listing.get(ROOT_PATH)
  if (!entry) {
    await state.files.write(ROOT_PATH, encodeRoot({ v: FORMAT_VERSION, libraryId: crypto.randomUUID() }))
  } else if (state.libraryId !== null && entry.updatedAt === state.rootStamp) {
    return
  }
  const root = decoded(decodeRoot(await state.files.read(ROOT_PATH)))
  state.rootStamp = entry?.updatedAt ?? null
  adopt(root.libraryId)
}

const readSnapshots = async (state: LibraryState, wanted: readonly string[]) => {
  await pool(wanted, READERS, async path => {
    const snapshot = decoded(await decodeSnapshot(await state.files.read(path)))
    absorb(state, snapshot.ops)
    raiseCovers(state, snapshot.covers)
    state.snapshots.set(path, snapshot.covers)
  })
}

const uncoveredSegments = (state: LibraryState, listing: Listing): string[] =>
  [...listing.keys()].filter(path => {
    const segment = path.startsWith(LOG_PREFIX) ? parseSegmentPath(path) : null
    return segment !== null && segment.writer !== state.writer && !state.appliedPaths.has(path)
      && segment.seq > (state.loadedCovers[segment.writer] ?? 0)
  })

const readSegments = async (state: LibraryState, wanted: readonly string[], missingOnNotFound?: string[]) => {
  await pool(wanted, READERS, async path => {
    try {
      const bytes = await state.files.read(path)
      absorb(state, decoded(await decodeSegment(bytes)).ops)
      state.appliedPaths.add(path)
    } catch (error) {
      if (missingOnNotFound && errorCode(error) === 'not-found') {
        missingOnNotFound.push(path)
        return
      }
      throw error
    }
  })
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
      const entries = pass === 1 && options.initialList ? await options.initialList() : await state.files.list()
      const listing: Listing = new Map(entries.map(entry => [entry.path, entry]))
      options.onListing?.(listing)
      for (const path of state.snapshots.keys()) if (!listing.has(path)) state.snapshots.delete(path)
      for (const path of state.appliedPaths) if (!listing.has(path)) state.appliedPaths.delete(path)
      const wantedSnapshots = [...listing.keys()].filter(path => path.startsWith(SNAP_PREFIX) && !state.snapshots.has(path))
      const wantedSegments = uncoveredSegments(state, listing)
      if (wantedSnapshots.length === 0) {
        await Promise.all([readRoot(state, listing, adopt), readSegments(state, wantedSegments)])
      } else if (wantedSegments.length <= PARALLEL_SEGMENT_LIMIT) {
        const missingSegments: string[] = []
        await Promise.all([
          readRoot(state, listing, adopt),
          readSnapshots(state, wantedSnapshots),
          readSegments(state, wantedSegments, missingSegments),
        ])
        for (const path of missingSegments) {
          const segment = parseSegmentPath(path)
          if (!segment || segment.seq > (state.loadedCovers[segment.writer] ?? 0)) {
            throw platformError('not-found', `Missing segment ${path}.`)
          }
        }
      } else {
        await Promise.all([readRoot(state, listing, adopt), readSnapshots(state, wantedSnapshots)])
        await readSegments(state, uncoveredSegments(state, listing))
      }
      setStatus(state, 'ready')
      return listing
    } catch (error) {
      if (errorCode(error) === 'not-found' && pass < PASSES) continue
      setStatus(state, statusOf(error))
      return null
    }
  }
}
