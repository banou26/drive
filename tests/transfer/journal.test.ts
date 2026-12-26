// The ponyfill's input fallback answers handles that refuse to be stored, by design, and an upload whose entry was lost
// with its handle could not be offered again after a reload.
import type { UploadJob } from '../../src/transfer/job'

import { describe, expect, test } from 'vite-plus/test'

import { createIdbJobStore, createMemoryJobStore, takeOver } from '../../src/transfer/journal'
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

/** The device database, counting the transactions opened on it. */
const counted = () => {
  const factory = fakeIndexedDB()
  let count = 0
  const open: IDBFactory['open'] = name => {
    const opening = factory.open(name)
    const transaction = opening.result.transaction.bind(opening.result)
    opening.result.transaction = (...args) => {
      count++
      return transaction(...args)
    }
    return opening
  }
  return { factory: { open } as IDBFactory, transactions: () => count }
}

describe('createIdbJobStore', () => {
  test('a handle holding its methods as own properties cannot be cloned, as the ponyfill makes it', () => {
    expect(() => structuredClone(uncloneable())).toThrow()
  })

  test('a job whose handle cannot be stored is stored without it', async () => {
    const factory = fakeIndexedDB()
    await createIdbJobStore('lib', factory).put([{ job: job('a'), handle: uncloneable() }])
    expect(await createIdbJobStore('lib', factory).all()).toEqual([{ job: job('a') }])
  })

  test('a handle that can be stored is kept', async () => {
    const factory = fakeIndexedDB()
    const handle = { kind: 'file', name: 'a.txt' } as unknown as FileSystemFileHandle
    await createIdbJobStore('lib', factory).put([{ job: job('a'), handle }])
    expect(await createIdbJobStore('lib', factory).all()).toEqual([{ job: job('a'), handle }])
  })

  test('a list goes in one transaction, and only the handle that cannot be stored is left out of it', async () => {
    const { factory, transactions } = counted()
    const store = createIdbJobStore('lib', factory)
    const handle = { kind: 'file', name: 'b.txt' } as unknown as FileSystemFileHandle
    await store.put([{ job: job('a'), handle: uncloneable(), facts: { sha256: 'x', media: null } }, { job: job('b'), handle }, { job: job('c') }])
    expect(transactions()).toBe(1)
    expect(await store.all()).toEqual([{ job: job('a'), facts: { sha256: 'x', media: null } }, { job: job('b'), handle }, { job: job('c') }])
    await store.remove(['a', 'c'])
    expect(transactions()).toBe(3)
    expect(await store.all()).toEqual([{ job: job('b'), handle }])
  })

  test('an empty list opens no transaction', async () => {
    const { factory, transactions } = counted()
    const store = createIdbJobStore('lib', factory)
    await store.put([])
    await store.remove([])
    expect(transactions()).toBe(0)
  })

  test('without a database the jobs are kept in memory', async () => {
    const store = createIdbJobStore('lib', undefined)
    await store.put([{ job: job('a') }, { job: job('b') }])
    await store.remove(['a'])
    expect(await store.all()).toEqual([{ job: job('b') }])
  })

  test('a removed job is gone after a reopen', async () => {
    const factory = fakeIndexedDB()
    const store = createIdbJobStore('lib', factory)
    await store.put([{ job: job('a') }, { job: job('b') }])
    await store.remove(['a'])
    expect(await createIdbJobStore('lib', factory).all()).toEqual([{ job: job('b') }])
  })
})

describe('takeOver', () => {
  test('writes back whole what it takes, and leaves a job that ended', async () => {
    const store = createMemoryJobStore()
    const kept = { handle: { kind: 'file', name: 'a.txt' } as unknown as FileSystemFileHandle, facts: { sha256: 'x', media: null } }
    const ended = { job: { ...job('b'), phase: 'done' as const } }
    await store.put([{ job: { ...job('a'), phase: 'stored' }, ...kept }, ended])
    const taken = { job: { ...job('a'), phase: 'stored', owner: 'new' }, ...kept }
    expect(await takeOver(store, 'new', async () => false, () => false)).toEqual([{ ...taken, file: null }])
    expect(await store.all()).toEqual([taken, ended])
  })
})
