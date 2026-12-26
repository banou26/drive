// An import is thousands of jobs, so what is done to all of them has to be one change, or it starts what it should stop
// and takes minutes.
import type { Id } from '../../src/domain/types'
import type { StoredJob } from '../../src/transfer/journal'
import type { Uploads } from '../../src/transfer/uploads'

import { describe, expect, test } from 'vite-plus/test'

import { FKN_BACKEND } from '../../src/domain/types'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { file, named, phases, picked, rig, until } from './helpers'
import { album, bytesOf, photo, photos, service } from './import-rig'

/** A journal that records what each write holds. */
const recorded = () => {
  const store = createMemoryJobStore()
  const puts: StoredJob[][] = []
  const removes: Id[][] = []
  return {
    puts,
    removes,
    journal: {
      ...store,
      put: async (jobs: readonly StoredJob[]) => {
        if (jobs.length > 0) puts.push([...jobs])
        return store.put(jobs)
      },
      remove: async (ids: readonly Id[]) => {
        if (ids.length > 0) removes.push([...ids])
        return store.remove(ids)
      },
    },
  }
}

/** The phases at each notification from here on. */
const watched = (uploads: Uploads) => {
  const seen: string[][] = []
  uploads.subscribe(() => seen.push(phases(uploads)))
  return seen
}

describe('cancelAll', () => {
  test('ends what is queued, fetched, uploading, failed or without its file in one change, and starts nothing', async () => {
    const { journal, removes } = recorded()
    const setup = await rig({ journal, failures: 3 })
    const gone = await rig({ journal: createMemoryJobStore() })
    const from = service()
    const lost = gone.start()
    const held = gone.platform.hold('objects.put')
    await lost.add(picked([file('lost.txt')]), null)
    await journal.put(await gone.journal.all())
    held()
    const uploads = setup.start({ remote: from.remote })
    await uploads.recover()
    await uploads.add(picked([file('failed.txt')]), null)
    await until(uploads, () => phases(uploads).includes('failed'))
    const release = setup.platform.hold('objects.put')
    await uploads.add(photos(20), null)
    ;(await from.ask(0)).give(bytesOf('p0'))
    await until(uploads, () => uploads.view().jobs.some(job => job.mime === 'image/png'))
    expect(new Set(phases(uploads))).toEqual(new Set(['needs-file', 'failed', 'uploading', 'queued']))
    const [asks, puts] = [from.keys().length, setup.put.calls()]
    const seen = watched(uploads)
    removes.length = 0
    uploads.cancelAll()
    expect(seen).toEqual([Array(22).fill('cancelled')])
    expect(removes.map(ids => ids.length)).toEqual([22])
    expect([(await from.ask(1)).signal.aborted, (await from.ask(2)).signal.aborted]).toEqual([true, true])
    release()
    await setup.put.settled()
    expect([from.keys().length, setup.put.calls()]).toEqual([asks, puts])
    expect(setup.server.objectUrls('alice')).toEqual([])
    expect(await journal.all()).toEqual([])
    expect(uploads.busy()).toBe(false)
  })

  test('leaves one being saved to end by itself, and clears a pause', async () => {
    const setup = await rig()
    const from = service()
    const uploads = setup.start({ remote: from.remote })
    await uploads.add(photos(4), null)
    const release = setup.platform.hold('files.write')
    ;(await from.ask(0)).give(bytesOf('p0'))
    await until(uploads, () => phases(uploads)[0] === 'stored')
    ;(await from.ask(1)).refuse('busy')
    await until(uploads, () => uploads.view().pause === 'busy')
    const seen = watched(uploads)
    uploads.cancelAll()
    expect(seen).toEqual([['stored', 'cancelled', 'cancelled', 'cancelled']])
    expect(uploads.view().pause).toBe(null)
    expect(setup.timers.filter(timer => timer.live && timer.ms === 300_000)).toEqual([])
    release()
    await until(uploads, () => phases(uploads)[0] === 'done')
    expect(named(setup.library, 'p0.png')).toHaveLength(1)
  })

  test('lets go of what it cancelled, so a new import goes on', async () => {
    const setup = await rig()
    setup.backends.set(FKN_BACKEND, {
      ...setup.put.backend,
      put: (_data, options) => new Promise((_, reject) => options?.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
    })
    const from = service(bytesOf)
    const uploads = setup.start({ remote: from.remote })
    for (const asked of [3, 6, 9]) {
      await uploads.add(photos(3), null)
      await from.ask(asked - 1)
      await until(uploads, () => uploads.view().jobs.filter(job => job.phase === 'uploading' && job.mime !== '').length === 3)
      uploads.cancelAll()
    }
  })

  test('with 20,000 imports waiting, adding them starts three and cancelling them starts none', async () => {
    const { journal, puts, removes } = recorded()
    const setup = await rig({ journal })
    const from = service()
    const uploads = setup.start({ remote: from.remote })
    await uploads.add(photos(20_000), null)
    expect(from.keys()).toEqual(['p0', 'p1', 'p2'])
    expect(puts[0]).toHaveLength(20_000)
    const seen = watched(uploads)
    uploads.cancelAll()
    expect(seen).toHaveLength(1)
    expect(removes.map(ids => ids.length)).toEqual([20_000])
    expect(from.keys()).toHaveLength(3)
  })
})

describe('retryAll', () => {
  test('puts every failed job back in one change, one whose file is gone waiting for it', async () => {
    const { journal, puts } = recorded()
    const setup = await rig({ journal })
    const first = setup.start({ remote: service(() => 'not-found').remote })
    await first.add(photos(3), null)
    await until(first, () => phases(first).every(phase => phase === 'failed'))
    const { origin, ...failed } = first.view().jobs[2]!
    await journal.put([{ job: { ...failed, id: 'gone' } }])
    first.close()
    const again = service(bytesOf)
    const uploads = setup.start({ remote: again.remote, tabId: 'tab-b' })
    await uploads.recover()
    expect(phases(uploads)).toEqual(['failed', 'failed', 'failed', 'failed'])
    const seen = watched(uploads)
    puts.length = 0
    uploads.retryAll()
    expect(seen[0]).toEqual(['queued', 'queued', 'queued', 'needs-file'])
    expect(puts[0]!.map(({ job }) => [job.phase, job.attempts, job.error])).toEqual([...Array(3).fill(['queued', 0, null]), ['needs-file', 0, null]])
    await until(uploads, () => phases(uploads).slice(0, 3).every(phase => phase === 'done'))
    expect(again.keys()).toEqual(['p0', 'p1', 'p2'])
  })

  test('changes nothing when nothing failed', async () => {
    const setup = await rig()
    const uploads = setup.start({ remote: service().remote })
    await uploads.add(photos(1), null)
    const before = uploads.view()
    uploads.retryAll()
    expect(uploads.view()).toBe(before)
  })
})

describe('importing', () => {
  test('names the imports queued or under way, and is the same object until one comes or goes', async () => {
    const setup = await rig()
    const from = service(key => (key === 'p0' ? 'not-found' : undefined))
    const uploads = setup.start({ remote: from.remote })
    expect(uploads.importing()).toEqual(new Set())
    await uploads.add([...photos(4), ...picked([file('notes.txt')])], null)
    expect(uploads.importing()).toEqual(new Set(['p0', 'p1', 'p2', 'p3']))
    await until(uploads, () => phases(uploads)[0] === 'failed' && phases(uploads)[4] === 'done')
    expect(uploads.importing()).toEqual(new Set(['p1', 'p2', 'p3']))
    ;(await from.ask(from.keys().indexOf('p1'))).give(bytesOf('p1'))
    await until(uploads, () => phases(uploads)[1] === 'done')
    const failed = uploads.view().jobs[0]!.id
    uploads.retry(failed)
    expect(uploads.importing()).toEqual(new Set(['p0', 'p2', 'p3']))
    await until(uploads, () => phases(uploads)[0] === 'failed')
    const left = uploads.importing()
    expect(left).toEqual(new Set(['p2', 'p3']))
    uploads.cancel(failed)
    uploads.clearFinished()
    expect(uploads.importing()).toBe(left)
    await uploads.add([photo('b')], null)
    expect(uploads.importing()).toEqual(new Set(['p2', 'p3', 'b']))
  })

  test('leaves out those that were in Photos already', async () => {
    const setup = await rig()
    await setup.library.commit(album('trip'))
    const uploads = setup.start({ remote: service(bytesOf).remote })
    await uploads.add([photo('a'), photo('a', { album: 'trip' })], null)
    expect(uploads.importing()).toEqual(new Set(['a']))
    await until(uploads, () => phases(uploads).every(phase => phase === 'done'))
    expect(uploads.importing()).toEqual(new Set())
  })
})

describe('after a photo failed', () => {
  const PAUSE_MS = 5 * 60_000

  test('Retry ends the pause of a service that was busy, so the photo is fetched at once', async () => {
    const setup = await rig()
    let busy = true
    const from = service(key => (busy ? 'busy' : bytesOf(key)))
    const uploads = setup.start({ remote: from.remote })
    await uploads.add(photos(1), null)
    for (const phase of ['queued', 'queued', 'failed']) {
      await until(uploads, () => uploads.view().pause === 'busy')
      expect(phases(uploads)).toEqual([phase])
      if (phase === 'queued') setup.fire(PAUSE_MS)
    }
    busy = false
    uploads.retryAll()
    await until(uploads, () => phases(uploads)[0] === 'done')
    expect(uploads.view().pause).toBeNull()
  })

  test('Retry of a file from this device leaves that pause to the imports', async () => {
    const setup = await rig({ failures: 3 })
    const from = service(() => 'busy')
    const uploads = setup.start({ remote: from.remote })
    await uploads.add(picked([file('a.txt')]), null)
    await until(uploads, () => phases(uploads)[0] === 'failed')
    await uploads.add([photo('b')], null)
    await until(uploads, () => uploads.view().pause === 'busy')
    uploads.retry(uploads.view().jobs[0]!.id)
    expect(uploads.view().pause).toBe('busy')
  })

  test('importing it again takes the place of what failed, but not of an import for another album', async () => {
    const setup = await rig()
    await setup.library.commit([...album('trip'), ...album('home')])
    let refuse = true
    const from = service(key => (refuse ? 'not-found' : bytesOf(key)))
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([photo('a'), photo('b', { album: 'trip' })], null)
    await until(uploads, () => phases(uploads).every(phase => phase === 'failed'))
    refuse = false
    await uploads.add([photo('a', { album: 'home' }), photo('b', { album: 'home' })], null)
    await until(uploads, () => phases(uploads).filter(phase => phase === 'done').length === 2)
    expect(uploads.view().jobs.map(job => [job.origin?.key, job.album, job.phase])).toEqual([['b', 'trip', 'failed'], ['a', 'home', 'done'], ['b', 'home', 'done']])
    expect((await setup.journal.all()).map(({ job }) => [job.origin?.key, job.album])).toEqual([['b', 'trip']])
  })

  test('what was cancelled leaves the list with the next upload', async () => {
    const setup = await rig()
    const uploads = setup.start({ remote: service().remote })
    await uploads.add(photos(3), null)
    uploads.cancelAll()
    expect(phases(uploads)).toEqual(['cancelled', 'cancelled', 'cancelled'])
    await uploads.add(picked([file('a.txt')]), null)
    expect(uploads.view().jobs.map(job => job.name)).toEqual(['a.txt'])
  })
})
