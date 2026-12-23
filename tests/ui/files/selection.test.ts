// The selection decides what Delete, Move and Download act on, so a range or an arrow that picks the wrong rows acts on
// files the person never chose.
import type { Selection, SelectionAction } from '../../../src/ui/files/selection'

import { describe, expect, test } from 'vite-plus/test'

import { emptySelection, select } from '../../../src/ui/files/selection'

const ids = ['a', 'b', 'c', 'd', 'e']

const run = (...actions: SelectionAction[]): Selection => actions.reduce(select, emptySelection)

const chosen = (selection: Selection) => [...selection.selected].sort()

describe('select', () => {
  test('a click selects one row and anchors there', () => {
    const state = run({ type: 'click', id: 'b' }, { type: 'click', id: 'd' })
    expect(chosen(state)).toEqual(['d'])
    expect(state.anchor).toBe('d')
    expect(state.active).toBe('d')
  })

  test('a toggle adds and removes one row', () => {
    expect(chosen(run({ type: 'click', id: 'a' }, { type: 'toggle', id: 'c' }))).toEqual(['a', 'c'])
    expect(chosen(run({ type: 'click', id: 'a' }, { type: 'toggle', id: 'c' }, { type: 'toggle', id: 'a' }))).toEqual(['c'])
  })

  test('a range runs from the anchor, in either direction, and keeps the anchor', () => {
    const down = run({ type: 'click', id: 'b' }, { type: 'range', id: 'd', ids })
    expect(chosen(down)).toEqual(['b', 'c', 'd'])
    const up = select(down, { type: 'range', id: 'a', ids })
    expect(chosen(up)).toEqual(['a', 'b'])
    expect(up.anchor).toBe('b')
  })

  test('a range from a toggled row anchors at that row', () => {
    expect(chosen(run({ type: 'click', id: 'a' }, { type: 'toggle', id: 'd' }, { type: 'range', id: 'e', ids }))).toEqual(['d', 'e'])
  })

  test('arrows move one row and select it, starting from the top or the bottom', () => {
    expect(chosen(run({ type: 'move', by: 1, extend: false, ids }))).toEqual(['a'])
    expect(chosen(run({ type: 'move', by: -1, extend: false, ids }))).toEqual(['e'])
    expect(chosen(run({ type: 'click', id: 'b' }, { type: 'move', by: 1, extend: false, ids }))).toEqual(['c'])
  })

  test('arrows stop at both ends', () => {
    expect(run({ type: 'click', id: 'e' }, { type: 'move', by: 1, extend: false, ids }).active).toBe('e')
    expect(run({ type: 'click', id: 'a' }, { type: 'move', by: -1, extend: false, ids }).active).toBe('a')
    expect(run({ type: 'click', id: 'c' }, { type: 'move', by: -Infinity, extend: false, ids }).active).toBe('a')
    expect(run({ type: 'click', id: 'c' }, { type: 'move', by: Infinity, extend: false, ids }).active).toBe('e')
  })

  test('shift with an arrow extends from the anchor and can shrink back', () => {
    const grown = run({ type: 'click', id: 'b' }, { type: 'move', by: 1, extend: true, ids }, { type: 'move', by: 1, extend: true, ids })
    expect(chosen(grown)).toEqual(['b', 'c', 'd'])
    expect(chosen(select(grown, { type: 'move', by: -1, extend: true, ids }))).toEqual(['b', 'c'])
  })

  test('a file that is only listed keeps its place in the selection under its new name', () => {
    const state = run({ type: 'click', id: 'b' }, { type: 'toggle', id: 'd' }, { type: 'rename', from: 'd', to: 'z' })
    expect([chosen(state), state.anchor, state.active]).toEqual([['b', 'z'], 'z', 'z'])
    expect(run({ type: 'click', id: 'b' }, { type: 'rename', from: 'd', to: 'z' })).toEqual(run({ type: 'click', id: 'b' }))
  })

  test('select all keeps the active row', () => {
    const state = run({ type: 'click', id: 'c' }, { type: 'all', ids })
    expect(chosen(state)).toEqual(ids)
    expect(state.active).toBe('c')
  })

  test('clear empties the selection and keeps the active row, reset forgets both', () => {
    const cleared = run({ type: 'click', id: 'c' }, { type: 'clear' })
    expect(chosen(cleared)).toEqual([])
    expect(cleared.active).toBe('c')
    expect(run({ type: 'click', id: 'c' }, { type: 'reset' })).toEqual(emptySelection)
  })

  test('replace sets selection, anchor, and active, with optional overrides for marquee drags', () => {
    const plain = run({ type: 'click', id: 'e' }, { type: 'replace', ids: ['b', 'c'] })
    expect(chosen(plain)).toEqual(['b', 'c'])
    expect(plain.anchor).toBe('b')
    expect(plain.active).toBe('c')

    const midDrag = select(plain, { type: 'replace', ids: ['a', 'b'], anchor: 'a', active: 'c' })
    expect(chosen(midDrag)).toEqual(['a', 'b'])
    expect(midDrag.anchor).toBe('a')
    expect(midDrag.active).toBe('c')
  })

  test('an arrow from a row no longer listed starts again from the top', () => {
    expect(run({ type: 'click', id: 'gone' }, { type: 'move', by: 1, extend: false, ids }).active).toBe('a')
  })

  test('an arrow on an empty list changes nothing', () => {
    const state = run({ type: 'click', id: 'a' })
    expect(select(state, { type: 'move', by: 1, extend: false, ids: [] })).toBe(state)
  })
})

describe('the photo grid\'s picks', () => {
  // The timeline's order, newest first, which is not the order the ids sort in.
  const timeline = ['p9', 'p2', 'p7', 'p1', 'p5', 'p3']

  test('a shift click adds the range in timeline order from the last toggled photo, keeping what was picked', () => {
    const state = run({ type: 'toggle', id: 'p3' }, { type: 'toggle', id: 'p2' }, { type: 'extend', id: 'p1', ids: timeline })
    expect(chosen(state)).toEqual(['p1', 'p2', 'p3', 'p7'])
    expect(state.anchor).toBe('p1')
  })

  test('the range runs upward too, and the next one starts where the last ended', () => {
    const state = run({ type: 'toggle', id: 'p5' }, { type: 'extend', id: 'p2', ids: timeline }, { type: 'toggle', id: 'p7' }, { type: 'extend', id: 'p9', ids: timeline })
    expect(chosen(state)).toEqual(['p1', 'p2', 'p5', 'p7', 'p9'])
  })

  test('a shift click with nothing picked picks that one photo', () => {
    expect(chosen(run({ type: 'extend', id: 'p7', ids: timeline }))).toEqual(['p7'])
  })

  test('a day\'s check marks or clears its photos and leaves the rest', () => {
    const marked = run({ type: 'toggle', id: 'p9' }, { type: 'mark', ids: ['p1', 'p5'], on: true })
    expect(chosen(marked)).toEqual(['p1', 'p5', 'p9'])
    expect(chosen(select(marked, { type: 'mark', ids: ['p1', 'p5', 'p3'], on: false }))).toEqual(['p9'])
    expect(select(marked, { type: 'mark', ids: ['p1'], on: false }).anchor).toBe('p9')
  })
})
