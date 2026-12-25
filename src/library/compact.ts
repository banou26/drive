import type { Covers } from '../domain/ops'
import type { LibraryState } from './state'
import type { Listing } from './sync'

import { newWriterId } from '../domain/clock'
import { surviving } from '../domain/merge'
import { dominates, FORMAT_VERSION, LOG_PREFIX, parseSegmentPath, SNAP_PREFIX } from '../domain/ops'
import { encodeSnapshot } from './codec'
import { raiseCovers } from './state'
import { LONG_JOB_SEGMENTS, pool } from './sync'

const DELETE_LIMIT = 200
const REMOVERS = 6

const segmentOf = (path: string) => (path.startsWith(LOG_PREFIX) ? parseSegmentPath(path) : null)

const coveredBy = (covers: Covers, path: string) => {
  const segment = segmentOf(path)
  return segment !== null && segment.seq <= (covers[segment.writer] ?? 0)
}

// Per writer, the highest seq with every seq above the loaded covers up to it folded into this session's registers.
const nextCovers = (state: LibraryState): Covers => {
  const covers: Covers = { ...state.loadedCovers }
  const applied = new Map<string, Set<number>>()
  for (const path of state.appliedPaths) {
    const segment = segmentOf(path)
    if (segment) applied.set(segment.writer, (applied.get(segment.writer) ?? new Set()).add(segment.seq))
  }
  for (const [writer, seqs] of applied) {
    let seq = covers[writer] ?? 0
    while (seqs.has(seq + 1)) seq++
    if (seq > 0) covers[writer] = seq
  }
  if (state.storedSeq > (covers[state.writer] ?? 0)) covers[state.writer] = state.storedSeq
  return covers
}

// S3: a snapshot only adds a file, and counts as loaded once its write resolved.
const compact = async (state: LibraryState) => {
  const covers = nextCovers(state)
  const path = `${SNAP_PREFIX}${newWriterId()}`
  await state.files.write(path, await encodeSnapshot({ v: FORMAT_VERSION, covers, ops: surviving(state.registers) }))
  state.snapshots.set(path, covers)
  raiseCovers(state, covers)
}

// S4: a listed file goes only when a snapshot this session loaded or wrote holds its ops.
const redundant = (state: LibraryState, listing: Listing): string[] => {
  const loaded = [...state.snapshots].map(([path, covers]) => ({ path, covers }))
  const dominated = loaded.filter(snapshot => listing.has(snapshot.path) && loaded.some(other => dominates(other, snapshot)))
  const kept = loaded.filter(snapshot => !dominated.includes(snapshot))
  const segments = [...listing.keys()].filter(path => kept.some(snapshot => coveredBy(snapshot.covers, path)))
  return [...dominated.map(snapshot => snapshot.path), ...segments].slice(0, DELETE_LIMIT)
}

/**
 * How many listed segments above the loaded covers trigger compaction. A snapshot is the whole library again, and a long job
 * stores a segment for nearly every file: with a snapshot after each dozen, copying 10,000 files would send 2 GB of them.
 */
export const defaultCompactAfter = (state: LibraryState, listing: Listing): number => {
  const isRecent = [...listing.values()]
    .some(({ path, updatedAt }) => path.startsWith(SNAP_PREFIX) && Math.abs(state.now() - Date.parse(updatedAt)) < 120_000)
  return isRecent ? LONG_JOB_SEGMENTS : 12
}

/** Compacts when enough listed segments sit above the loaded covers, then deletes what loaded snapshots made redundant. */
export const maintain = async (state: LibraryState, listing: Listing, compactAfter: number) => {
  const uncovered = [...listing.keys()].filter(path => segmentOf(path) !== null && !coveredBy(state.loadedCovers, path))
  if (uncovered.length >= compactAfter) await compact(state)
  await pool(redundant(state, listing), REMOVERS, path => state.files.remove(path))
}
