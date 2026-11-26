import type { Media } from '../../domain/types'

/** One day of the grid. `label` is `null` for a group drawn without a header. `day` is its `YYYY-MM-DD`, or empty. */
export type Group = { day: string, label: string | null, aspects: readonly number[] }

export type Tile = { left: number, width: number }

export type HeaderRow = { top: number, height: number, day: string, label: string, group: number }

/** `start` is the index, across every group, of the row's first item. */
export type TileRow = { top: number, height: number, day: string, start: number, tiles: Tile[] }

export type Row = HeaderRow | TileRow

export type Layout = { rows: Row[], height: number, count: number }

export const GAP = 4
export const HEADER = 48
export const MIN_ASPECT = 0.5
export const MAX_ASPECT = 2.5
const STRETCH = 1.5

export const targetHeight = (width: number): number => (width >= 720 ? 220 : 120)

/** Width over height, clamped, with a default by kind when the size is unknown. */
export const aspectOf = (media: Pick<Media, 'kind' | 'width' | 'height'> | undefined): number => {
  if (!media || media.width <= 0 || media.height <= 0) return media?.kind === 'video' ? 16 / 9 : 4 / 3
  return Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, media.width / media.height))
}

const sum = (values: readonly number[], from: number, to: number) => {
  let total = 0
  for (let index = from; index < to; index++) total += values[index] ?? 0
  return total
}

/** The height at which `count` items of total aspect `aspects` span `width` exactly. */
const spanning = (width: number, aspects: number, count: number) => (width - GAP * (count - 1)) / aspects

const tilesOf = (aspects: readonly number[], from: number, to: number, height: number): Tile[] => {
  const tiles: Tile[] = []
  let left = 0
  for (let index = from; index < to; index++) {
    const width = (aspects[index] ?? 0) * height
    tiles.push({ left, width })
    left += width + GAP
  }
  return tiles
}

/**
 * Justified rows: a row takes items while they fit at the target height, then takes or leaves the next one, whichever
 * scales nearer the target without passing 1.5 times it, and is scaled to span the width. A day's last row keeps the
 * target height, left aligned, unless one item alone is wider than the width.
 */
export const layout = (groups: readonly Group[], width: number, target = targetHeight(width)): Layout => {
  const rows: Row[] = []
  if (width <= 0) return { rows, height: 0, count: groups.reduce((total, group) => total + group.aspects.length, 0) }
  let top = 0
  let start = 0
  const push = (day: string, aspects: readonly number[], from: number, to: number, height: number) => {
    rows.push({ top, height, day, start: start + from, tiles: tilesOf(aspects, from, to, height) })
    top += height + GAP
  }
  groups.forEach((group, index) => {
    const { aspects, day } = group
    if (aspects.length === 0) return
    if (group.label !== null) {
      rows.push({ top, height: HEADER, day, label: group.label, group: index })
      top += HEADER
    }
    let from = 0
    while (from < aspects.length) {
      let to = from + 1
      while (to < aspects.length && (sum(aspects, from, to + 1) * target + GAP * (to - from)) <= width) to++
      if (to === aspects.length) {
        const natural = sum(aspects, from, to) * target + GAP * (to - from - 1)
        push(day, aspects, from, to, natural > width ? spanning(width, sum(aspects, from, to), to - from) : target)
        break
      }
      const leave = spanning(width, sum(aspects, from, to), to - from)
      const take = spanning(width, sum(aspects, from, to + 1), to - from + 1)
      const taking = leave > target * STRETCH || Math.abs(take - target) < Math.abs(leave - target)
      if (taking) to++
      const height = taking ? take : leave
      push(day, aspects, from, to, height)
      from = to
    }
    start += aspects.length
  })
  const last = rows.at(-1)
  return { rows, height: last ? last.top + last.height : 0, count: start }
}

const firstBelow = (rows: readonly Row[], y: number) => {
  let low = 0
  let high = rows.length
  while (low < high) {
    const middle = (low + high) >> 1
    const row = rows[middle] as Row
    if (row.top + row.height <= y) low = middle + 1
    else high = middle
  }
  return low
}

/** The rows any part of which lies within `overscan` pixels of the viewport, `end` exclusive. */
export const rowsIn = (rows: readonly Row[], scrollTop: number, viewportHeight: number, overscan: number) => {
  const start = firstBelow(rows, scrollTop - overscan)
  let low = start
  let high = rows.length
  const bottom = scrollTop + viewportHeight + overscan
  while (low < high) {
    const middle = (low + high) >> 1
    if ((rows[middle] as Row).top < bottom) low = middle + 1
    else high = middle
  }
  return { start, end: low }
}

export type Stop = { month: string, at: number }

/** The first row of each month and where it sits, as a fraction of the whole height. */
export const stops = (rows: readonly Row[]): Stop[] => {
  const last = rows.at(-1)
  const total = last ? last.top + last.height : 0
  const found: Stop[] = []
  for (const row of rows) {
    const month = row.day.slice(0, 7)
    if (month !== '' && found.at(-1)?.month !== month) found.push({ month, at: total > 0 ? row.top / total : 0 })
  }
  return found
}

/** The `YYYY-MM` of the row at `fraction` of the whole height. */
export const monthAt = (rows: readonly Row[], fraction: number): string => {
  const last = rows.at(-1)
  if (!last) return ''
  const total = last.top + last.height
  const row = rows[Math.min(rows.length - 1, firstBelow(rows, Math.min(1, Math.max(0, fraction)) * total + 0.5))]
  return row?.day.slice(0, 7) ?? ''
}

/** The tile row holding item `index`. */
export const rowOfItem = (rows: readonly Row[], index: number): number => {
  let low = 0
  let high = rows.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    const row = rows[middle] as Row
    const first = 'tiles' in row ? row.start : (rows[middle + 1] as TileRow | undefined)?.start ?? Infinity
    if (first <= index) low = middle
    else high = middle - 1
  }
  return low
}

/** The item a step of `by` rows lands on: the tile nearest the same centre in the next tile row that way. */
export const itemAbove = (rows: readonly Row[], index: number, by: 1 | -1): number => {
  const at = rowOfItem(rows, index)
  const row = rows[at] as TileRow
  const tile = row.tiles[index - row.start]
  if (!tile) return index
  const centre = tile.left + tile.width / 2
  for (let next = at + by; next >= 0 && next < rows.length; next += by) {
    const other = rows[next] as Row
    if (!('tiles' in other)) continue
    let best = 0
    other.tiles.forEach((each, offset) => {
      const gap = Math.abs(each.left + each.width / 2 - centre)
      const bestTile = other.tiles[best] as Tile
      if (gap < Math.abs(bestTile.left + bestTile.width / 2 - centre)) best = offset
    })
    return other.start + best
  }
  return index
}
