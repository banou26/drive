import { describe, expect, test } from 'vite-plus/test'

import { edgeVelocity, intersects, listHits, marqueeEndpoints, mergeMarquee, rectOf } from '../../../src/ui/files/marquee'

describe('marquee geometry', () => {
  test('rectOf normalizes drags in any direction and clamps inside bounds', () => {
    expect(rectOf({ x: 140, y: 200 }, { x: -10, y: 12 }, { width: 300, height: 500, minTop: 36 })).toEqual({
      left: 0,
      top: 36,
      right: 140,
      bottom: 200,
    })
    expect(rectOf({ x: 20, y: 50 }, { x: 420, y: 700 }, { width: 300, height: 500, minTop: 36 })).toEqual({
      left: 20,
      top: 50,
      right: 300,
      bottom: 500,
    })
  })

  test('intersects treats 0-px drags along one axis as 1 px thick and excludes strict edge touches', () => {
    const card = { left: 100, top: 100, right: 200, bottom: 180 }
    expect(intersects({ left: 150, top: 90, right: 150, bottom: 110 }, card)).toBe(true)
    expect(intersects({ left: 90, top: 140, right: 110, bottom: 140 }, card)).toBe(true)
    expect(intersects({ left: 200, top: 100, right: 240, bottom: 180 }, card)).toBe(false)
    expect(intersects({ left: 100, top: 180, right: 200, bottom: 220 }, card)).toBe(false)
  })

  test('listHits computes exact intersected rows across virtualized row positions', () => {
    const ids = ['r0', 'r1', 'r2', 'r3', 'r4']
    expect(listHits(ids, { left: 10, top: 0, right: 20, bottom: 36 }, 40, 36)).toEqual([])
    expect(listHits(ids, { left: 10, top: 80, right: 10, bottom: 156 }, 40, 36)).toEqual(['r1', 'r2'])
    expect(listHits(ids, { left: 10, top: 40, right: 10, bottom: 500 }, 40, 36)).toEqual(ids)
    expect(listHits(ids, { left: 10, top: 76, right: 10, bottom: 76 }, 40, 36)).toEqual(['r1'])
  })

  test('mergeMarquee handles replace, add, and toggle while keeping display order', () => {
    const order = ['a', 'b', 'c', 'd', 'e']
    const base = new Set(['a', 'c'])
    expect(mergeMarquee(base, ['b', 'd'], 'replace', order)).toEqual(['b', 'd'])
    expect(mergeMarquee(base, ['d', 'b'], 'add', order)).toEqual(['a', 'b', 'c', 'd'])
    expect(mergeMarquee(base, ['b', 'c'], 'toggle', order)).toEqual(['a', 'b'])
  })

  test('edgeVelocity accelerates near top and bottom bounds and returns 0 inside', () => {
    expect(edgeVelocity(200, 36, 500)).toBe(0)
    expect(edgeVelocity(40, 36, 500)).toBeLessThan(0)
    expect(edgeVelocity(10, 36, 500)).toBe(-18)
    expect(edgeVelocity(490, 36, 500)).toBeGreaterThan(0)
    expect(edgeVelocity(530, 36, 500)).toBe(18)
  })

  test('marqueeEndpoints assigns anchor at start and active at release end for all drag directions', () => {
    const hits = ['r2', 'r3', 'r4']
    expect(marqueeEndpoints([], { x: 10, y: 10 }, { x: 20, y: 50 })).toEqual({ anchor: null, active: null })
    expect(marqueeEndpoints(hits, { x: 10, y: 100 }, { x: 20, y: 220 })).toEqual({ anchor: 'r2', active: 'r4' })
    expect(marqueeEndpoints(hits, { x: 10, y: 220 }, { x: 120, y: 100 })).toEqual({ anchor: 'r4', active: 'r2' })
    expect(marqueeEndpoints(hits, { x: 200, y: 120 }, { x: 40, y: 110 })).toEqual({ anchor: 'r4', active: 'r2' })
    expect(marqueeEndpoints(hits, { x: 40, y: 120 }, { x: 200, y: 105 })).toEqual({ anchor: 'r2', active: 'r4' })
  })
})
