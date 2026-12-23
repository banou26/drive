// A job outlives its tab in the journal, and a value the library refuses there would keep its file on Saving for good.
import type { Remote } from '../../src/transfer/uploads'

import { describe, expect, test } from 'vite-plus/test'

import { planAdd } from '../../src/transfer/plan'
import { folder, viewOf } from '../ui/view'
import { photo } from './import-rig'

const plan = (picked: Remote[], view = viewOf([])) => {
  let ids = 0
  return planAdd(view, picked, null, { owner: 'tab-a', now: 5, newId: () => `id${++ids}` })
}

describe('an import becomes a job', () => {
  test('with what it says, and nothing else of the item it comes from', () => {
    const item = { ...photo('a', { zone: 540, starred: true, album: 'trip' }), picture: 'https://photos.example.test/a', takenAt: 9 }
    const { drafts, planned } = plan([item], viewOf([folder('photos', 'Photos')]))
    expect(drafts).toEqual([])
    expect(planned).toEqual([{ job: {
      id: 'id1', owner: 'tab-a', nodeId: 'id2', contentId: 'id3', parentId: 'photos', name: 'a.png', size: item.size, mime: '',
      modifiedAt: 1_700_000_000_000, addedAt: 5, phase: 'queued', loaded: 0, attempts: 0, error: null, stored: null,
      origin: { source: 'google-photos', key: 'a' }, zone: 540, starred: true, album: 'trip',
    } }])
  })

  test('thousands of them make their folder once', () => {
    const { drafts, planned } = plan(Array.from({ length: 5_000 }, (_, index) => photo(`p${index}`)))
    expect(drafts.map(draft => draft.g)).toEqual(['born', 'name', 'parent'])
    expect(new Set(planned.map(({ job }) => job.parentId))).toEqual(new Set([drafts[0]!.id]))
  })

  test.for([
    [840, 840], [-840, -840], [0, 0], [345, 345],
    [841, undefined], [-841, undefined], [330.5, undefined], [Number.NaN, undefined], [undefined, undefined],
  ] as const)('a zone of %s is kept as %s', ([zone, kept]) => {
    expect(plan([photo('a', { zone })]).planned[0]!.job.zone).toBe(kept)
  })
})
