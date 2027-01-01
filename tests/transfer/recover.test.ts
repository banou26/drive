// A reload drops every upload in flight, so the journal alone has to carry each job to the library exactly once.
import { describe, expect, test } from 'vite-plus/test'

import { createMemoryJobStore } from '../../src/transfer/journal'
import { leave } from '../../src/transfer/policy'
import { gate, world } from '../library/helpers'
import { file, named, phases, picked, rig, until } from './helpers'

const deadOwner = { hold: () => {}, alive: async () => false }
const liveOwner = { hold: () => {}, alive: async (tab: string) => tab === 'tab-a' }

describe('recover', () => {
  test.for(['before', 'after'] as const)('a reselected file sent %s recovery resumes only its own waiting job', async when => {
    const first = await rig()
    const original = file('same.txt', 'first')
    const other = file('same.txt', 'other')
    const release = first.platform.hold('objects.put')
    const a = first.start()
    await a.add(picked([original, other]), null)
    const jobs = a.view().jobs
    a.close()
    release()
    // The tab closed before it saved that the person had picked the second file again.
    for (const job of jobs) await first.journal.put({ job: { ...job, phase: 'needs-file' } })
    const second = await rig({ journal: first.journal, tabId: 'hidden', presence: deadOwner })
    const resume = second.platform.hold('objects.put')
    const b = second.start()
    if (when === 'after') await b.recover()
    const files = new Map([[jobs[0]!.id, file('same.txt', 'changed')], [jobs[1]!.id, other]])
    await b.recover(files)
    expect(phases(b)).toEqual(['needs-file', 'uploading'])
    await b.recover(files)
    expect(second.put.calls()).toBe(1)
    resume()
    await until(b, () => !b.busy())
    expect(phases(b)).toEqual(['needs-file', 'done'])
    expect((await first.journal.all()).map(entry => entry.job.id)).toEqual([jobs[0]!.id])
  })

  test('a closed tab left its file in memory, and the device journal still names that job', async () => {
    const first = await rig()
    const release = first.platform.hold('objects.put')
    const original = file('here.txt')
    const a = first.start()
    await a.add(picked([original]), null)
    const id = a.view().jobs[0]!.id
    a.close()
    release()
    const second = await rig({ journal: first.journal, tabId: 'hidden', presence: deadOwner })
    const b = second.start()
    await b.recover(new Map([[id, original]]))
    await until(b, () => !b.busy())
    expect(phases(b)).toEqual(['done'])
    expect(second.put.calls()).toBe(1)
    expect(await first.journal.all()).toEqual([])
  })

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
    await journal.put({ job: { ...job!, phase } })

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
    await journal.put({ job: { ...job!, phase: 'uploading' } })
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
    b.provide(picked([file('photo.jpg', 'pixels', 1005)]))
    b.provide(picked([file('other.jpg', 'pixels', 5)]))
    expect(phases(b)).toEqual(['needs-file'])
    b.provide(picked([file('photo.jpg', 'pixels', 5)]))
    await until(b, () => phases(b)[0] === 'done')
    expect(named(second.library, 'photo.jpg')).toHaveLength(1)
  })

  test('a reselected file matching within the same whole second resumes a waiting job', async () => {
    const shared = world()
    const journal = createMemoryJobStore()
    const first = await rig({ shared, journal })
    const release = first.platform.hold('objects.put')
    const a = first.start()
    await a.add(picked([file('shared.jpg', 'pixels', 1_700_000_000_456)]), null)
    a.close()
    release()

    const second = await rig({ shared, journal, tabId: 'tab-b', presence: deadOwner })
    const b = second.start()
    await b.recover()
    expect(phases(b)).toEqual(['needs-file'])

    b.provide(picked([file('shared.jpg', 'pixels', 1_700_000_001_000)]))
    expect(phases(b)).toEqual(['needs-file'])

    b.provide(picked([file('shared.jpg', 'pixels', 1_700_000_000_000)]))
    await until(b, () => phases(b)[0] === 'done')
    expect(named(second.library, 'shared.jpg')).toHaveLength(1)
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
})
