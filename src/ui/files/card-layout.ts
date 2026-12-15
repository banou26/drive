import type { Id } from '../../domain/types'
import type { TileRow } from '../photos/layout'
import type { Rect } from './marquee'

import { rowsIn } from '../photos/layout'
import { intersects } from './marquee'

/** Equal-width cards, compact folder rows first. Geometry is shared by drawing, arrows and drag selection. */
export const cardLayout = (width: number, count: number, folders: number, details: boolean) => {
  const lines: TileRow[] = []
  if (!width || !count) return { lines, height: 0, columns: 0 }
  const narrow = width < 620
  const inset = narrow ? 12 : 20
  const gap = narrow ? 10 : 14
  const room = width - 2 * inset + gap
  const columns = Math.max(width >= 300 ? 2 : 1, Math.floor(room / ((narrow ? 154 : 192) + gap)))
  const stride = room / columns
  const tiles = Array.from({ length: columns }, (_, i) => ({ left: inset + i * stride, width: stride - gap }))
  const fileHeight = Math.round(Math.min(172, (stride - gap) * 0.57)) + 86
  let top = gap
  const add = (start: number, end: number, height: number) => {
    for (let index = start; index < end; index += columns) {
      lines.push({ top, start: index, day: '', height, tiles: end - index >= columns ? tiles : tiles.slice(0, end - index) })
      top += height + gap
    }
  }
  add(0, folders, details ? 74 : 52)
  add(folders, count, fileHeight)
  return { lines, height: top + 8, columns }
}

/** Hit testing uses every intersected row, even ones that have scrolled out of the DOM. */
export const cardHits = (ids: readonly Id[], lines: readonly TileRow[], rect: Rect): Id[] => {
  const { start, end } = rowsIn(lines, rect.top, Math.max(1, rect.bottom - rect.top), 0)
  const hit: Id[] = []
  for (const line of lines.slice(start, end)) {
    line.tiles.forEach(({ left, width }, column) => {
      const id = ids[line.start + column]
      if (id && intersects(rect, { left, top: line.top, right: left + width, bottom: line.top + line.height })) hit.push(id)
    })
  }
  return hit
}
