// The Share dialog and the Shared section show what a folder or album link is now: none, one that opens, one this tab
// is stopping, or one left ending that needs "Try again", and say why a step failed in one short line.
import type { Content, Share } from '../../../src/domain/types'

import { describe, expect, test } from 'vite-plus/test'

import { emptyView } from '../../../src/domain/view'
import { platformError } from '../../../src/platform/port'
import { endFailure, endingOf, endKey, linkRow, linkState, makeFailure, offersPlaces, stoppingText } from '../../../src/ui/sharing/links'
import { stopFailure } from '../../../src/ui/sharing/stopping'
import { file } from '../view'

const share = (id: string, extra: Partial<Share> = {}): Share => ({
  id,
  kind: 'folder',
  target: 'trip',
  name: 'Trip',
  madeAt: 0,
  count: 3,
  manifest: { locator: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000001', key: 'k' },
  pack: null,
  exposed: [],
  ending: false,
  ...extra,
})

const viewWith = (...shares: Share[]) => ({ ...emptyView(), shares: new Map(shares.map(each => [each.id, each])) })

describe('linkState', () => {
  test('no link', () => {
    expect(linkState(viewWith(), 'folder', 'trip')).toBeNull()
    expect(linkState(viewWith(share('a', { target: 'other' }), share('b', { kind: 'album' })), 'folder', 'trip')).toBeNull()
  })

  test('a live link', () => {
    const live = share('a')
    expect(linkState(viewWith(live), 'folder', 'trip')).toEqual({ live })
  })

  test('a link being stopped, until a new one is made', () => {
    const ending = share('a', { ending: true })
    expect(linkState(viewWith(ending), 'folder', 'trip')).toEqual({ ending })
    const live = share('b')
    expect(linkState(viewWith(ending, live), 'folder', 'trip')).toEqual({ live })
  })
})

test('makeFailure says why in one short line', () => {
  expect(makeFailure(platformError('quota', 'storage: over quota'))).toBe('Not enough storage to share.')
  expect(makeFailure(new Error('This folder already has a link.'))).toBe('This folder already has a link.')
  expect(makeFailure(new Error('The place could not be removed from "What? IMG_1.HEIC".'))).toBe('The place could not be removed from "What? IMG_1.HEIC".')
  expect(makeFailure(new Error('The file "a.txt" has no copy a link can reach.'))).toBe('The file "a.txt" has no copy a link can reach.')
  expect(makeFailure(new Error('First line. Second line.'))).toBe('The link could not be made.')
  expect(makeFailure(new Error('Unexpected token " in "a.json" at 3'))).toBe('The link could not be made.')
  expect(makeFailure('nope')).toBe('The link could not be made.')
})

test.for([
  ['rate', 'storage: too many objects stored this hour, try again later', 'Upload limit reached for this hour. Try again later.'],
  ['object-cap', 'Object limit exceeded', 'This account holds the maximum number of files.'],
] as const)('a link that cannot be made or stopped because of the limit "%s" says so', ([code, message, said]) => {
  for (const failure of [makeFailure, endFailure, stopFailure]) expect(failure(platformError(code, message))).toBe(said)
})

// A file moved in from another storage was given no type, yet its place is left out all the same.
test.for([
  ['a.txt', 'image/heic', true],
  ['clip', 'video/mp4', true],
  ['IMG_1.HEIC', 'application/octet-stream', true],
  ['IMG_1.CR3', '', true],
  ['clip.mov', 'application/octet-stream', true],
  ['IMG_1.HEIC.json', 'application/json', false],
  ['notes', 'application/octet-stream', false],
] as const)('%s of type "%s" offers to include places: %s', ([name, mime, offered]) => {
  const node = file('f', name)
  const content: Content = { id: node.contentId, size: 1, mime, key: '', replicas: [] }
  expect(offersPlaces({ ...emptyView(), contents: new Map([[content.id, content]]) }, node)).toBe(offered)
})

describe('a link being stopped', () => {
  const idle = new Map()
  const busy = (done: number, total: number) => new Map([[endKey('a'), { done, total }]])
  const started = new Map([[endKey('a'), null]])

  test('endingOf: this tab working on it, ending with no one here on it, or live', () => {
    expect(endingOf(share('a'), idle)).toBeNull()
    expect(endingOf(share('a', { ending: true }), idle)).toBe('retry')
    expect(endingOf(share('a', { ending: true }), busy(12, 340))).toEqual({ busy: { done: 12, total: 340 } })
    expect(endingOf(share('a'), started)).toEqual({ busy: null })
    expect(endingOf(share('a', { ending: true }), new Map([[endKey('b'), null]]))).toBe('retry')
  })

  test('linkRow: the count with a menu, the progress with nothing, or Stopping with Try again', () => {
    expect(linkRow(share('a'), idle)).toEqual({ text: '3 items', action: 'menu' })
    expect(linkRow(share('a', { count: 1 }), idle)).toEqual({ text: '1 item', action: 'menu' })
    expect(linkRow(share('a', { ending: true }), busy(12, 340))).toEqual({ text: 'Stopping 12 of 340', action: null })
    expect(linkRow(share('a'), started)).toEqual({ text: 'Stopping', action: null })
    expect(linkRow(share('a', { ending: true }), idle)).toEqual({ text: 'Stopping', action: 'retry' })
  })

  test('stoppingText and endFailure', () => {
    expect(stoppingText(null)).toBe('Stopping')
    expect(stoppingText({ done: 0, total: 2 })).toBe('Stopping 0 of 2')
    expect(endFailure(platformError('quota', 'storage: over quota'))).toBe('Not enough storage to finish stopping.')
    expect(endFailure(new Error('This link is gone.'))).toBe('Stopping could not finish.')
    expect(stopFailure(platformError('quota', 'storage: over quota'))).toBe('Not enough storage to stop sharing.')
    expect(stopFailure(new Error('This link is gone.'))).toBe('Sharing could not be stopped.')
  })
})
