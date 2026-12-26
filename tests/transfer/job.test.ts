// The journal outlives tabs, so a job read back from it must move only along the rules, whatever event arrives.
import type { JobEvent, Phase, UploadJob } from '../../src/transfer/job'

import { describe, expect, test } from 'vite-plus/test'

import { transition } from '../../src/transfer/job'

const PHASES: Phase[] = ['queued', 'uploading', 'stored', 'done', 'failed', 'cancelled', 'needs-file']

const STORED = { replica: { backendId: 'fkn', locator: 'l', encrypted: true, storedSize: 38 }, key: 'k' }

const job = (phase: Phase, extra: Partial<UploadJob> = {}): UploadJob => ({
  id: 'j', owner: 'tab-a', nodeId: 'n', contentId: 'c', parentId: null, name: 'a.txt', size: 10, mime: 'text/plain',
  modifiedAt: 1, addedAt: 2, phase, loaded: 3, attempts: 0, error: null, stored: null, ...extra,
})

type Row = [event: JobEvent, from: Phase, extra: Partial<UploadJob>, expected: Partial<UploadJob>]

const ROWS: Row[] = [
  [{ type: 'start' }, 'queued', {}, { phase: 'uploading', loaded: 0 }],
  [{ type: 'progress', loaded: 7 }, 'uploading', {}, { loaded: 7 }],
  [{ type: 'fetched', size: 24, mime: 'image/jpeg' }, 'uploading', {}, { phase: 'uploading', size: 24, mime: 'image/jpeg', loaded: 12 }],
  [{ type: 'stored', stored: STORED }, 'uploading', {}, { phase: 'stored', stored: STORED }],
  [{ type: 'committed' }, 'stored', { stored: STORED }, { phase: 'done' }],
  [{ type: 'failed', code: 'unavailable' }, 'uploading', { attempts: 0 }, { phase: 'queued', attempts: 1 }],
  [{ type: 'failed', code: 'unavailable' }, 'uploading', { attempts: 1 }, { phase: 'queued', attempts: 2 }],
  [{ type: 'failed', code: 'integrity' }, 'uploading', { attempts: 2 }, { phase: 'failed', attempts: 2, error: 'integrity' }],
  [{ type: 'held' }, 'uploading', { attempts: 1 }, { phase: 'queued', attempts: 1 }],
  ...(['queued', 'uploading', 'stored', 'failed', 'needs-file'] as const).map((from): Row =>
    [{ type: 'cancel' }, from, {}, { phase: 'cancelled' }]),
  [{ type: 'retry' }, 'failed', { attempts: 2, error: 'unavailable' }, { phase: 'queued', attempts: 0, error: null }],
  [{ type: 'lost' }, 'queued', {}, { phase: 'needs-file' }],
  [{ type: 'lost' }, 'uploading', {}, { phase: 'needs-file' }],
  [{ type: 'found' }, 'needs-file', {}, { phase: 'queued' }],
  [{ type: 'adopt', owner: 'tab-b' }, 'uploading', {}, { phase: 'queued', owner: 'tab-b' }],
  ...(['queued', 'stored', 'failed', 'needs-file'] as const).map((from): Row =>
    [{ type: 'adopt', owner: 'tab-b' }, from, {}, { phase: from, owner: 'tab-b' }]),
]

const applies = (event: JobEvent, from: Phase) => ROWS.some(([rowEvent, rowFrom]) => rowEvent.type === event.type && rowFrom === from)

describe('transition', () => {
  test.for(ROWS)('%o from %s', ([event, from, extra, expected]) => {
    const before = job(from, extra)
    const after = transition(before, event)
    expect(after).not.toBe(before)
    expect(after).toMatchObject(expected)
    expect(before.phase).toBe(from)
  })

  const EVENTS: JobEvent[] = [
    { type: 'start' }, { type: 'progress', loaded: 7 }, { type: 'fetched', size: 24, mime: 'image/jpeg' },
    { type: 'stored', stored: STORED }, { type: 'committed' },
    { type: 'failed', code: 'unavailable' }, { type: 'held' }, { type: 'cancel' }, { type: 'retry' }, { type: 'lost' },
    { type: 'found' }, { type: 'adopt', owner: 'tab-b' },
  ]

  const INAPPLICABLE = EVENTS.flatMap(event => PHASES.filter(from => !applies(event, from)).map(from => [event, from] as const))

  test.for(INAPPLICABLE)('%o from %s is the same object', ([event, from]) => {
    const before = job(from, { stored: STORED })
    expect(transition(before, event)).toBe(before)
  })

  test('failed never applies to a stored job', () => {
    const before = job('stored', { stored: STORED })
    expect(transition(before, { type: 'failed', code: 'unavailable' })).toBe(before)
  })

  test('an import never needs a file from this device', () => {
    for (const from of ['queued', 'uploading'] as const) {
      const before = job(from, { origin: { source: 'google-photos', key: 'k' } })
      expect(transition(before, { type: 'lost' })).toBe(before)
    }
  })

  test('done and cancelled are never adopted', () => {
    for (const from of ['done', 'cancelled'] as const) {
      const before = job(from)
      expect(transition(before, { type: 'adopt', owner: 'tab-b' })).toBe(before)
    }
  })
})
