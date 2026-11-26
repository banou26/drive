// Uploads go where the settings say at the moment each one starts, and FKN's own limits must not hold back storage
// that has none of them.
import type { Quota } from '../../src/platform/port'
import type { UploadsOptions } from '../../src/transfer/uploads'

import { afterEach, describe, expect, test } from 'vite-plus/test'

import { FKN_BACKEND } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { createUploads } from '../../src/transfer/uploads'
import { ACCOUNT, folder } from '../library/helpers'
import { file, nobody, phases, picked, until } from './helpers'
import { dav, pathsOf, replicaOn, storageWorld } from './storage-rig'
import { fakeMedia } from '../media/fake'

const closers: Array<() => void> = []

afterEach(() => {
  for (const close of closers.splice(0)) close()
})

type Device = Awaited<ReturnType<ReturnType<typeof storageWorld>['device']>>

const start = (device: Device, quota: Quota | null = null) => {
  const options: UploadsOptions = {
    library: device.library,
    backends: device.backends,
    journal: createMemoryJobStore(),
    tabId: 'tab-a',
    presence: nobody,
    quota: () => quota,
    refreshQuota: async () => {},
    media: fakeMedia(),
  }
  const uploads = createUploads(options)
  closers.push(uploads.close)
  return uploads
}

describe('uploads to the primary', () => {
  test('an encrypted added primary gets the bytes, and a second device sees the file and reads it', async () => {
    const w = storageWorld()
    const d = await w.device()
    const primary = await d.storage.add(dav('Box', true))
    await d.storage.setPrimary(primary)
    const uploads = start(d)
    await uploads.add(picked([file('hello.txt', 'hello box')]), null)
    await until(uploads, () => phases(uploads)[0] === 'done')
    expect(w.server.objectUrls(ACCOUNT)).toEqual([])
    expect(pathsOf(w.storeOf(primary))).toHaveLength(1)
    const other = await w.device()
    expect(await other.read('hello.txt')).toBe('hello box')
  })

  test('a readable primary keeps the file at its tree path, and a second of the same name at its tagged path', async () => {
    const w = storageWorld()
    const d = await w.device()
    await d.library.commit(folder('d1', 'Docs'))
    const primary = await d.storage.add(dav('Disk', false))
    await d.storage.setPrimary(primary)
    const uploads = start(d)
    await uploads.add(picked([file('a.txt', 'first')]), 'd1')
    await until(uploads, () => phases(uploads)[0] === 'done')
    await uploads.add(picked([file('a.txt', 'second')]), 'd1')
    await until(uploads, () => phases(uploads)[1] === 'done')
    const second = uploads.view().jobs[1]!
    const tag = second.nodeId.slice(0, 8)
    expect(pathsOf(w.storeOf(primary))).toEqual([`Docs/a (${tag}).txt`, 'Docs/a.txt'])
    expect(replicaOn(d.library, second.contentId, primary)?.locator).toBe(`Docs/a (${tag}).txt`)
  })

  test('the 4 MiB reserve and the quota pause do not apply to an added primary', async () => {
    const w = storageWorld()
    const d = await w.device()
    const primary = await d.storage.add(dav('Box', true))
    await d.storage.setPrimary(primary)
    const uploads = start(d, { usedBytes: 0, limitBytes: 0, remaining: 0 })
    await uploads.add(picked([file('a.txt')]), null)
    await until(uploads, () => phases(uploads)[0] === 'done')
    expect(uploads.view().pause).toBe(null)
  })

  test('a quota rejection from an added primary is a failure, not a pause', async () => {
    const w = storageWorld()
    const d = await w.device()
    const primary = await d.storage.add(dav('Box', true))
    await d.storage.setPrimary(primary)
    d.wraps.set(primary, backend => ({ ...backend, put: () => Promise.reject(platformError('quota', 'full')) }))
    const uploads = start(d)
    await uploads.add(picked([file('a.txt')]), null)
    await until(uploads, () => phases(uploads)[0] === 'failed')
    expect(uploads.view().jobs[0]).toMatchObject({ error: 'quota', attempts: 2 })
    expect(uploads.view().pause).toBe(null)
  })

  test('the primary is read when a job starts', async () => {
    const w = storageWorld()
    const d = await w.device()
    const primary = await d.storage.add(dav('Box', true))
    const uploads = start(d)
    await uploads.add(picked([file('a.txt')]), null)
    await until(uploads, () => phases(uploads)[0] === 'done')
    await d.storage.setPrimary(primary)
    await uploads.add(picked([file('b.txt')]), null)
    await until(uploads, () => phases(uploads)[1] === 'done')
    const [first, second] = uploads.view().jobs
    expect(replicaOn(d.library, first!.contentId, FKN_BACKEND)).toBeDefined()
    expect(replicaOn(d.library, second!.contentId, primary)).toBeDefined()
    expect(replicaOn(d.library, second!.contentId, FKN_BACKEND)).toBeUndefined()
  })
})
