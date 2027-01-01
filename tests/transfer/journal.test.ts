// The ponyfill's input fallback answers handles that refuse to be stored, by design, and an upload whose entry was lost
// with its handle could not be offered again after a reload.
import type { UploadJob } from '../../src/transfer/job'

import { describe, expect, test } from 'vite-plus/test'

import { createIdbJobStore, fileOf } from '../../src/transfer/journal'
import { fakeIndexedDB } from './idb'

const job = (id: string): UploadJob => ({
  id,
  owner: 'tab',
  nodeId: `n-${id}`,
  contentId: `c-${id}`,
  parentId: null,
  name: `${id}.txt`,
  size: 3,
  mime: 'text/plain',
  modifiedAt: 1,
  addedAt: 1,
  phase: 'queued',
  loaded: 0,
  attempts: 0,
  error: null,
  stored: null,
})

const uncloneable = () => ({ kind: 'file', name: 'a.txt', getFile: async () => new File(['abc'], 'a.txt') }) as unknown as FileSystemFileHandle

describe('createIdbJobStore', () => {
  test('a handle holding its methods as own properties cannot be cloned, as the ponyfill makes it', () => {
    expect(() => structuredClone(uncloneable())).toThrow()
  })

  test('a job whose handle cannot be stored is stored without it', async () => {
    const factory = fakeIndexedDB()
    await createIdbJobStore('lib', factory).put({ job: job('a'), handle: uncloneable() })
    expect(await createIdbJobStore('lib', factory).all()).toEqual([{ job: job('a') }])
  })

  test('a handle that can be stored is kept', async () => {
    const factory = fakeIndexedDB()
    const handle = { kind: 'file', name: 'a.txt' } as unknown as FileSystemFileHandle
    await createIdbJobStore('lib', factory).put({ job: job('a'), handle })
    expect(await createIdbJobStore('lib', factory).all()).toEqual([{ job: job('a'), handle }])
  })

  test('a removed job is gone after a reopen', async () => {
    const factory = fakeIndexedDB()
    const store = createIdbJobStore('lib', factory)
    await store.put({ job: job('a') })
    await store.put({ job: job('b') })
    await store.remove('a')
    expect(await createIdbJobStore('lib', factory).all()).toEqual([{ job: job('b') }])
  })

  test('a handoff saves the whole selection, never the bytes or an input handle', async () => {
    const factory = fakeIndexedDB()
    const journal = createIdbJobStore('lib', factory)
    const selection = [
      { job: job('a'), file: new File(['abc'], 'a.txt'), handle: uncloneable() },
      { job: job('b'), file: new File(['def'], 'b.txt') },
    ]
    expect(await journal.assign(selection, 'hidden')).toBe(true)
    expect(await createIdbJobStore('lib', factory).all()).toEqual(selection.map(({ job }) => ({ job: { ...job, owner: 'hidden' } })))
    expect(await createIdbJobStore('lib', undefined).assign(selection, 'other')).toBe(false)
  })
})

describe('fileOf', () => {
  test('matches handles within the same whole second and rejects a different second', async () => {
    const saved: UploadJob = { ...job('pic'), name: 'pic.jpg', size: 3, modifiedAt: 1_700_000_000_123 }
    const sameSec = new File(['abc'], 'pic.jpg', { lastModified: 1_700_000_000_000 })
    const sameHandle = {
      kind: 'file',
      name: 'pic.jpg',
      queryPermission: async () => 'granted',
      getFile: async () => sameSec,
    } as unknown as FileSystemFileHandle
    expect(await fileOf(sameHandle, saved)).toBe(sameSec)

    const otherSec = new File(['abc'], 'pic.jpg', { lastModified: 1_699_999_999_999 })
    const otherHandle = {
      kind: 'file',
      name: 'pic.jpg',
      queryPermission: async () => 'granted',
      getFile: async () => otherSec,
    } as unknown as FileSystemFileHandle
    expect(await fileOf(otherHandle, saved)).toBeNull()
  })
})
