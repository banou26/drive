// Zoom has to keep the spot under the pointer where it is and never show past the picture's edges.
import type { Size, Zoom } from '../../../src/ui/viewer/zoom'

import { describe, expect, test } from 'vite-plus/test'

import { bounded, FIT, fitSize, MAX_SCALE, panned, toggled, wheeled, zoomTo } from '../../../src/ui/viewer/zoom'

const view: Size = { width: 800, height: 600 }
const image: Size = { width: 800, height: 600 }

/** Where a point of the fitted picture, from its centre, shows on screen from the view's centre. */
const shown = (zoom: Zoom, x: number, y: number) => ({ x: zoom.x + zoom.scale * x, y: zoom.y + zoom.scale * y })

describe('fitSize', () => {
  test.for([
    ['a large landscape', { width: 4000, height: 3000 }, { width: 800, height: 600 }],
    ['a tall picture', { width: 1000, height: 3000 }, { width: 200, height: 600 }],
    ['a small picture is not enlarged', { width: 40, height: 30 }, { width: 40, height: 30 }],
    ['nothing loaded', { width: 0, height: 0 }, { width: 0, height: 0 }],
  ] as const)('%s', ([, natural, expected]) => {
    expect(fitSize(natural, view)).toEqual(expected)
  })
})

describe('toggled', () => {
  test('double click goes to 2x keeping the point under the pointer still', () => {
    const at = { x: 100, y: -50 }
    const zoom = toggled(FIT, at, image, view)
    expect(zoom.scale).toBe(2)
    expect(shown(zoom, 100, -50)).toEqual(at)
  })

  test('and back to fit', () => {
    expect(toggled(toggled(FIT, { x: 10, y: 10 }, image, view), { x: 0, y: 0 }, image, view)).toEqual(FIT)
  })

  test('at a corner the picture stops at its edge', () => {
    const zoom = toggled(FIT, { x: 400, y: 300 }, image, view)
    expect(zoom).toEqual({ scale: 2, x: -400, y: -300 })
  })
})

describe('wheeled', () => {
  test('up zooms in about the pointer, down zooms out', () => {
    const zoomed = wheeled(FIT, -300, { x: 50, y: 20 }, image, view)
    expect(zoomed.scale).toBeCloseTo(Math.E, 9)
    expect(shown(zoomed, 50, 20).x).toBeCloseTo(50, 9)
    expect(shown(zoomed, 50, 20).y).toBeCloseTo(20, 9)
    expect(wheeled(zoomed, 150, { x: 50, y: 20 }, image, view).scale).toBeLessThan(zoomed.scale)
  })

  test('never past fit or 8x', () => {
    expect(wheeled(FIT, 10_000, { x: 0, y: 0 }, image, view)).toEqual(FIT)
    expect(wheeled(FIT, -10_000, { x: 0, y: 0 }, image, view).scale).toBe(MAX_SCALE)
    expect(zoomTo(FIT, 0.2, { x: 0, y: 0 }, image, view).scale).toBe(1)
  })
})

describe('panned and bounded', () => {
  test('dragging moves the zoomed picture, but not past its edges', () => {
    const zoom = { scale: 2, x: 0, y: 0 }
    expect(panned(zoom, { x: 150, y: -40 }, image, view)).toEqual({ scale: 2, x: 150, y: -40 })
    expect(panned(zoom, { x: 5_000, y: -5_000 }, image, view)).toEqual({ scale: 2, x: 400, y: -300 })
  })

  test('at fit nothing moves', () => {
    expect(panned(FIT, { x: 100, y: 100 }, image, view)).toEqual(FIT)
  })

  test('a side narrower than the view stays centred', () => {
    const tall = { width: 200, height: 600 }
    expect(bounded({ scale: 2, x: 300, y: 500 }, tall, view)).toEqual({ scale: 2, x: 0, y: 300 })
  })
})
