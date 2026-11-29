import type { Id } from '../../domain/types'

export type Point = { x: number, y: number }
export type Rect = { left: number, top: number, right: number, bottom: number }
export type MarqueeMode = 'replace' | 'add' | 'toggle'

/** Minimum pointer travel in CSS pixels before a primary button press becomes a drag box. */
export const DRAG_THRESHOLD = 5

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/** Normalizes a drag box between `start` and `current`, clamped to scrollable content `bounds`. */
export const rectOf = (
  start: Point,
  current: Point,
  bounds: { width: number, height: number, minTop?: number },
): Rect => {
  const minTop = bounds.minTop ?? 0
  const maxX = Math.max(0, bounds.width)
  const maxY = Math.max(minTop, bounds.height)
  const sx = clamp(start.x, 0, maxX)
  const sy = clamp(start.y, minTop, maxY)
  const cx = clamp(current.x, 0, maxX)
  const cy = clamp(current.y, minTop, maxY)
  return {
    left: Math.min(sx, cx),
    top: Math.min(sy, cy),
    right: Math.max(sx, cx),
    bottom: Math.max(sy, cy),
  }
}

/** Whether drag `box` overlaps `item`, treating 0-px drags along one axis as 1 px thick. */
export const intersects = (box: Rect, item: Rect): boolean => {
  const right = Math.max(box.right, box.left + 1)
  const bottom = Math.max(box.bottom, box.top + 1)
  return box.left < item.right && right > item.left && box.top < item.bottom && bottom > item.top
}

/** Virtualization-safe hit test across all `ids` in a uniform-height vertical list. */
export const listHits = (ids: readonly Id[], rect: Rect, rowHeight: number, headerHeight: number): Id[] => {
  if (ids.length === 0 || rowHeight <= 0) return []
  const bottom = Math.max(rect.bottom, rect.top + 1)
  if (bottom <= headerHeight) return []
  const first = Math.max(0, Math.floor((rect.top - headerHeight) / rowHeight))
  const last = Math.min(ids.length - 1, Math.ceil((bottom - headerHeight) / rowHeight) - 1)
  if (last < first) return []
  return ids.slice(first, last + 1)
}

/** Combines `base` selection with marquee `hits` while preserving display `order`. */
export const mergeMarquee = (
  base: ReadonlySet<Id>,
  hits: readonly Id[],
  mode: MarqueeMode,
  order: readonly Id[],
): Id[] => {
  if (mode === 'replace') return [...hits]
  const next = new Set(base)
  if (mode === 'add') {
    for (const id of hits) next.add(id)
  } else {
    for (const id of hits) {
      if (next.has(id)) next.delete(id)
      else next.add(id)
    }
  }
  return order.filter(id => next.has(id))
}

/** Vertical scroll step in pixels per frame when dragging near or beyond container edges. */
export const edgeVelocity = (
  clientY: number,
  topEdge: number,
  bottomEdge: number,
  zone = 36,
  maxStep = 18,
): number => {
  if (zone <= 0 || maxStep <= 0 || bottomEdge <= topEdge) return 0
  if (clientY < topEdge + zone) {
    const ratio = clamp((topEdge + zone - clientY) / zone, 0, 1)
    return -Math.ceil(ratio * maxStep)
  }
  if (clientY > bottomEdge - zone) {
    const ratio = clamp((clientY - (bottomEdge - zone)) / zone, 0, 1)
    return Math.ceil(ratio * maxStep)
  }
  return 0
}

/** Places the anchor at the start end of `hits` and the active item at the release end from drag direction. */
export const marqueeEndpoints = (
  hits: readonly Id[],
  start: Point,
  current: Point,
): { anchor: Id | null, active: Id | null } => {
  if (hits.length === 0) return { anchor: null, active: null }
  const dx = current.x - start.x
  const dy = current.y - start.y
  const backward = Math.abs(dy) < 24 && Math.abs(dx) > Math.abs(dy) ? dx < 0 : dy < 0
  return backward
    ? { anchor: hits.at(-1) ?? null, active: hits[0] ?? null }
    : { anchor: hits[0] ?? null, active: hits.at(-1) ?? null }
}
