// A reload drops every upload in flight, so the journal alone has to carry each job to the library exactly once.
import { describe, expect, test } from 'vite-plus/test'

import { createMemoryJobStore } from '../../src/transfer/journal'
import { leave } from '../../src/transfer/policy'
import { gate, world } from '../library/helpers'
import { file, named, phases, picked, rig, until } from './helpers'
import { album, bytesOf, photo, photos, service } from './import-rig'

const deadOwner = { hold: () => {}, alive: async () => false }
const liveOwner = { hold: () => {}, alive: async (tab: string) => tab === 'tab-a' }

describe('recover', () => {
  test('a stored job of a closed tab commits once', async () => {
    const shared = world()
    const journal = createMemoryJobStore()
    let writes: ReturnType<typeof gate> | null = null
    const first = await rig({
      shared,
      journal,
      files: files => {
        writes = gate(files, 'write', path => path.startsWith('v2/log/'))
        return writes.files
      },
    })
    const a = first.start()
    await a.add(picked([file('kept.txt')]), null)
    await until(a, () => phases(a)[0] === 'stored')
    await writes!.arrived
    expect((await journal.all()).map(stored => stored.job.phase)).toEqual(['stored'])
    a.close()

    const second = await rig({ shared, journal, tabId: 'tab-b', presence: deadOwner })
    const b = second.start()
    await b.recover()
    expect(b.view().jobs.map(job => job.owner)).toEqual(['tab-b'])
    await until(b, () => phases(b)[0] === 'done')
    expect(second.put.calls()).toBe(0)
    expect(await journal.all()).toEqual([])

    writes!.release()
    const other = await shared.look()
    expect(named(other, 'kept.txt')).toHaveLength(1)
    expect(other.view().contents.size).toBe(1)
    expect(shared.server.objectUrls('alice')).toHaveLength(1)
  })

  // Dismissing it in the list deletes its file, which the person may have worked with for days by then.
  test.for(['uploading', 'stored'] as const)('a job whose file was saved just before the tab closed, still %s in the journal, is forgotten', async phase => {
    const shared = world()
    const journal = createMemoryJobStore()
    const first = await rig({ shared, journal })
    const a = first.start()
    await a.add(picked([file('kept.txt')]), null)
    await until(a, () => phases(a)[0] === 'done')
    const [job] = a.view().jobs
    a.close()
    await journal.put([{ job: { ...job!, phase } }])

    const second = await rig({ shared, journal, tabId: 'tab-b', presence: deadOwner })
    const b = second.start()
    await b.recover()
    expect([b.view().jobs, await journal.all()]).toEqual([[], []])
    expect(named(second.library, 'kept.txt')).toHaveLength(1)
  })

  test('a job whose file was made over bytes that are being deleted goes on', async () => {
    const shared = world()
    const journal = createMemoryJobStore()
    const first = await rig({ shared, journal })
    const a = first.start()
    await a.add(picked([file('kept.txt')]), null)
    await until(a, () => phases(a)[0] === 'done')
    const [job] = a.view().jobs
    a.close()
    await journal.put([{ job: { ...job!, phase: 'uploading' } }])
    await first.library.commit([leave(job!.contentId)])

    const second = await rig({ shared, journal, tabId: 'tab-b', presence: deadOwner })
    const b = second.start()
    await b.recover()
    expect(phases(b)).toEqual(['needs-file'])
  })

  test('a job with no handle needs its file, and only the same file completes it', async () => {
    const shared = world()
    const journal = createMemoryJobStore()
    const first = await rig({ shared, journal })
    const release = first.platform.hold('objects.put')
    const a = first.start()
    await a.add(picked([file('photo.jpg', 'pixels', 5)]), null)
    expect(phases(a)).toEqual(['uploading'])
    a.close()
    release()

    const second = await rig({ shared, journal, tabId: 'tab-b', presence: deadOwner })
    const b = second.start()
    await b.recover()
    expect(phases(b)).toEqual(['needs-file'])
    expect((await journal.all()).map(stored => stored.job.phase)).toEqual(['needs-file'])
    b.provide(picked([file('photo.jpg', 'pixelsss', 5)]))
    b.provide(picked([file('photo.jpg', 'pixels', 6)]))
    b.provide(picked([file('other.jpg', 'pixels', 5)]))
    expect(phases(b)).toEqual(['needs-file'])
    b.provide(picked([file('photo.jpg', 'pixels', 5)]))
    await until(b, () => phases(b)[0] === 'done')
    expect(named(second.library, 'photo.jpg')).toHaveLength(1)
  })

  test('a job with a granted handle queues again with the handle file', async () => {
    const shared = world()
    const journal = createMemoryJobStore()
    const first = await rig({ shared, journal })
    const release = first.platform.hold('objects.put')
    const a = first.start()
    const original = file('doc.txt', 'words', 9)
    const handle = { queryPermission: async () => 'granted', getFile: async () => original } as unknown as FileSystemFileHandle
    await a.add([{ file: original, handle, path: [] }], null)
    a.close()
    release()

    const second = await rig({ shared, journal, tabId: 'tab-b', presence: deadOwner })
    const b = second.start()
    await b.recover()
    await until(b, () => phases(b)[0] === 'done')
    expect(named(second.library, 'doc.txt')).toHaveLength(1)
  })

  test('a handle without permission needs its file', async () => {
    const shared = world()
    const journal = createMemoryJobStore()
    const first = await rig({ shared, journal })
    const release = first.platform.hold('objects.put')
    const a = first.start()
    const original = file('doc.txt', 'words', 9)
    const handle = { queryPermission: async () => 'prompt', getFile: async () => original } as unknown as FileSystemFileHandle
    await a.add([{ file: original, handle, path: [] }], null)
    a.close()
    release()

    const second = await rig({ shared, journal, tabId: 'tab-b', presence: deadOwner })
    const b = second.start()
    await b.recover()
    expect(phases(b)).toEqual(['needs-file'])
  })

  test('a job of a tab that is still open is left alone', async () => {
    const shared = world()
    const journal = createMemoryJobStore()
    const first = await rig({ shared, journal })
    const release = first.platform.hold('objects.put')
    const a = first.start()
    await a.add(picked([file('busy.txt')]), null)

    const second = await rig({ shared, journal, tabId: 'tab-b', presence: liveOwner })
    const b = second.start()
    await b.recover()
    expect(b.view().jobs).toEqual([])
    expect((await journal.all()).map(stored => stored.job.owner)).toEqual(['tab-a'])
    release()
    await until(a, () => phases(a)[0] === 'done')
    expect(second.put.calls()).toBe(0)
  })

  test('an import waits again and is fetched again, wherever a reload met it', async () => {
    const shared = world()
    const journal = createMemoryJobStore()
    const first = await rig({ shared, journal })
    const from = service()
    const a = first.start({ remote: from.remote })
    await a.add(photos(5), null)
    ;(await from.ask(0)).give(bytesOf('p0'))
    const release = first.platform.hold('objects.put')
    await until(a, () => a.view().jobs[0]!.mime === 'image/png')
    expect(phases(a)).toEqual(['uploading', 'uploading', 'uploading', 'queued', 'queued'])
    a.close()
    release()

    const second = await rig({ shared, journal, tabId: 'tab-b', presence: deadOwner })
    const idle = second.start()
    await idle.recover()
    expect(phases(idle)).toEqual(Array(5).fill('queued'))
    expect((await journal.all()).map(({ job }) => [job.phase, job.owner])).toEqual(Array(5).fill(['queued', 'tab-b']))
    idle.close()
    const again = service(bytesOf)
    const b = second.start({ remote: again.remote })
    await b.recover()
    await until(b, () => phases(b).every(phase => phase === 'done'))
    expect(again.keys()).toEqual(['p0', 'p1', 'p2', 'p3', 'p4'])
    expect(await journal.all()).toEqual([])
  })

  test('nothing is taken over while another tab holds the lock', async () => {
    const shared = world()
    const journal = createMemoryJobStore()
    const first = await rig({ shared, journal })
    const a = first.start({ remote: service().remote })
    await a.add(photos(2), null)
    a.close()
    const second = await rig({ shared, journal, tabId: 'tab-b', presence: deadOwner })
    const b = second.start({ remote: service().remote, recoverLock: async () => null })
    await b.recover()
    expect(b.view().jobs).toEqual([])
    expect((await journal.all()).map(({ job }) => job.owner)).toEqual(['tab-a', 'tab-a'])
  })

  test('two tabs that recover at once run each job once', async () => {
    const shared = world()
    const journal = createMemoryJobStore()
    const first = await rig({ shared, journal })
    const a = first.start({ remote: service().remote })
    await a.add(photos(8), null)
    a.close()

    let taken = false
    const lock = async <T>(run: () => Promise<T>): Promise<T | null> => {
      if (taken) return null
      taken = true
      return run().finally(() => {
        taken = false
      })
    }
    // Slow enough that the second tab still reads the old owner when the first did not wait for its write.
    const slow = { ...journal, put: async (jobs: Parameters<typeof journal.put>[0]) => {
      await new Promise(resolve => setTimeout(resolve, 20))
      return journal.put(jobs)
    } }
    const presence = { hold: () => {}, alive: async (tab: string) => tab !== 'tab-a' }
    const from = service()
    const tabs = await Promise.all(['tab-b', 'tab-c'].map(async tabId => {
      const setup = await rig({ shared, journal: slow, tabId, presence })
      return setup.start({ remote: from.remote, recoverLock: lock })
    }))
    await Promise.all(tabs.map(tab => tab.recover()))
    await tabs[1]!.recover()
    expect(tabs.map(tab => tab.view().jobs.length)).toEqual([8, 0])
  })

  test('again later it takes over a tab that closed since, and never a job of its own', async () => {
    const shared = world()
    const journal = createMemoryJobStore()
    const first = await rig({ shared, journal })
    const a = first.start({ remote: service().remote })
    await a.add(photos(2), null)

    let open = true
    const second = await rig({ shared, journal, tabId: 'tab-b', presence: { hold: () => {}, alive: async tab => open && tab === 'tab-a' } })
    const b = second.start({ remote: service().remote })
    await b.recover()
    expect(b.view().jobs).toEqual([])
    a.close()
    open = false
    // It is in the journal before it is in the list.
    const adding = b.add(picked([file('own.txt')]), null)
    await b.recover()
    await adding
    expect(b.view().jobs.map(job => job.name).sort()).toEqual(['own.txt', 'p0.png', 'p1.png'])
    const before = b.view()
    await b.recover()
    expect(b.view()).toBe(before)
  })

  test('a tab that signs in again takes back the jobs it had, without asking whether it is open', async () => {
    const shared = world()
    const journal = createMemoryJobStore()
    const setup = await rig({ shared, journal, presence: { hold: () => {}, alive: async () => true } })
    const before = setup.start({ remote: service().remote })
    await before.add(photos(2), null)
    before.close()
    const after = setup.start({ remote: service(bytesOf).remote })
    await after.recover()
    await until(after, () => phases(after).every(phase => phase === 'done'))
    expect(after.view().jobs).toHaveLength(2)
  })

  test('a photo found in Photos and cleared from the list does not come back', async () => {
    const setup = await rig()
    await setup.library.commit(album('trip'))
    const uploads = setup.start({ remote: service(bytesOf).remote })
    await uploads.add(photos(1), null)
    await until(uploads, () => phases(uploads)[0] === 'done')
    const release = setup.platform.hold('files.write')
    await uploads.add([photo('p0', { album: 'trip' })], null)
    expect(phases(uploads)).toEqual(['done', 'done'])
    uploads.clearFinished()
    expect(await setup.journal.all()).toHaveLength(1)
    await uploads.recover()
    expect(uploads.view().jobs).toEqual([])
    release()
  })

  test('each other tab is asked about once, whatever it left', async () => {
    const shared = world()
    const journal = createMemoryJobStore()
    const first = await rig({ shared, journal })
    const a = first.start({ remote: service().remote })
    await a.add(photos(30), null)
    a.close()
    const asked: string[] = []
    const second = await rig({ shared, journal, tabId: 'tab-b', presence: { hold: () => {}, alive: async tab => asked.push(tab) < 0 } })
    const b = second.start({ remote: service().remote })
    await b.recover()
    expect(b.view().jobs).toHaveLength(30)
    expect(asked).toEqual(['tab-a'])
  })
})
