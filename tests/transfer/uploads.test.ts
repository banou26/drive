// Uploads are the one way bytes enter the account, so each limit the platform enforces has to end in a state the UI can show.
import { describe, expect, test, vi } from 'vite-plus/test'

import { createFknBackend, sealedSize } from '../../src/backends/fkn'
import { FKN_BACKEND } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { ACCOUNT, folder, gate, world } from '../library/helpers'
import { atRest, file, named, phases, picked, rig, textOf, until } from './helpers'

const MIB = 1_048_576

describe('the happy path', () => {
  test('a file uploads, commits and is readable on a second device', async () => {
    const setup = await rig()
    const uploads = setup.start()
    await uploads.add(picked([file('hello.txt', 'hello drive')]), null)
    await until(uploads, () => phases(uploads)[0] === 'done')
    expect(uploads.busy()).toBe(false)
    expect(await setup.journal.all()).toEqual([])
    const other = await setup.look()
    const nodes = named(other, 'hello.txt')
    expect(nodes).toHaveLength(1)
    expect(nodes[0]?.parentId).toBe(null)
    expect(await textOf(other, new Map([[FKN_BACKEND, createFknBackend(setup.device().objects)]]), 'hello.txt')).toBe('hello drive')
  })

  test('the view is the same object until something changes', async () => {
    const setup = await rig()
    const uploads = setup.start()
    const first = uploads.view()
    expect(uploads.view()).toBe(first)
    await uploads.add(picked([file('a.txt')]), null)
    expect(uploads.view()).not.toBe(first)
  })

  test('never more than three puts at once, oldest first', async () => {
    const setup = await rig()
    const release = setup.platform.hold('objects.put')
    const uploads = setup.start()
    await uploads.add(picked(Array.from({ length: 7 }, (_, index) => file(`f${index}.txt`))), null)
    expect(phases(uploads)).toEqual(['uploading', 'uploading', 'uploading', 'queued', 'queued', 'queued', 'queued'])
    expect(setup.put.flying()).toBe(3)
    release()
    await until(uploads, () => phases(uploads).every(phase => phase === 'done'))
    expect(setup.put.most()).toBe(3)
    expect(setup.put.calls()).toBe(7)
  })

  test('ignored file names are skipped in any case', async () => {
    const setup = await rig()
    const uploads = setup.start()
    await uploads.add(picked(['.DS_Store', 'THUMBS.DB', 'Desktop.ini', 'a.txt'].map(name => file(name))), null)
    expect(uploads.view().jobs.map(job => job.name)).toEqual(['a.txt'])
  })

  test('progress reaches subscribers only when the 100 ms timer fires', async () => {
    const setup = await rig()
    const uploads = setup.start()
    const reports: number[] = []
    let deliver = () => {}
    const delivered = new Promise<void>(resolve => {
      deliver = resolve
    })
    setup.backends.set(FKN_BACKEND, {
      ...setup.put.backend,
      put: (data, options) => {
        for (const loaded of [1, 2, 3, 4]) options?.onProgress?.(loaded)
        deliver()
        return new Promise(() => {})
      },
    })
    await uploads.add(picked([file('a.txt', 'abcd')]), null)
    await delivered
    uploads.subscribe(() => reports.push(uploads.view().jobs[0]?.loaded ?? -1))
    expect(setup.timers.filter(timer => timer.live && timer.ms === 100)).toHaveLength(1)
    expect(reports).toEqual([])
    setup.fire(100)
    expect(reports).toEqual([4])
  })
})

describe('pauses', () => {
  type Setup = Awaited<ReturnType<typeof rig>>
  test.for([
    ['quota', (setup: Setup) => setup.server.setQuotaLimit(setup.server.usedBytes(ACCOUNT) + 1), (setup: Setup) => setup.server.setQuotaLimit(1_000_000_000)],
    ['object-cap', (setup: Setup) => setup.server.setObjectCap(0), (setup: Setup) => setup.server.setObjectCap(10_000)],
  ] as const)('%s holds the job, and it goes on with resume(), or by itself within 5 minutes', async ([pause, limit, lift]) => {
    const setup = await rig()
    await limit(setup)
    const uploads = setup.start()
    await uploads.add(picked([file('a.txt'), file('b.txt')]), null)
    await until(uploads, () => uploads.view().pause === pause)
    await setup.put.settled()
    expect(phases(uploads)).toEqual(['queued', 'queued'])
    expect(uploads.view().jobs.map(job => job.attempts)).toEqual([0, 0])
    await lift(setup)
    uploads.resume()
    expect(uploads.view().pause).toBe(null)
    await until(uploads, () => phases(uploads).every(phase => phase === 'done'))
    await limit(setup)
    await uploads.add(picked([file('c.txt')]), null)
    await until(uploads, () => uploads.view().pause === pause)
    await setup.put.settled()
    setup.fire(300_000)
    await until(uploads, () => setup.timers.filter(timer => timer.live && timer.ms === 300_000).length === 1)
    expect(uploads.view()).toMatchObject({ pause, jobs: [{}, {}, { phase: 'queued', attempts: 0 }] })
    await setup.put.settled()
    await lift(setup)
    setup.fire(300_000)
    await until(uploads, () => phases(uploads)[2] === 'done')
  })

  test('ends with the last file that waits, and is not looked at any more', async () => {
    const setup = await rig()
    await setup.server.setQuotaLimit(0)
    const uploads = setup.start()
    setup.setQuota({ usedBytes: 0, limitBytes: 0, remaining: 0 })
    await uploads.add(picked([file('a.txt'), file('b.txt')]), null)
    await until(uploads, () => uploads.view().pause === 'quota')
    const [one, other] = uploads.view().jobs
    uploads.cancel(one!.id)
    expect(uploads.view().pause).toBe('quota')
    uploads.cancel(other!.id)
    expect(uploads.view().pause).toBe(null)
    expect(setup.timers.filter(timer => timer.live)).toEqual([])
  })

  test('rate clears by itself after 5 minutes', async () => {
    const setup = await rig()
    await setup.server.setHourlyCreates(0)
    const uploads = setup.start()
    await uploads.add(picked([file('a.txt')]), null)
    await until(uploads, () => uploads.view().pause === 'rate')
    await setup.server.setHourlyCreates(1_000)
    expect(setup.timers.filter(timer => timer.live && timer.ms === 300_000)).toHaveLength(1)
    setup.fire(300_000)
    expect(uploads.view().pause).toBe(null)
    await until(uploads, () => phases(uploads)[0] === 'done')
  })

  test('the rechecked quota keeps 4 MiB free before a put starts', async () => {
    const setup = await rig()
    await setup.server.setQuotaLimit(setup.server.usedBytes(ACCOUNT) + sealedSize(10) + 4 * MIB - 1)
    const uploads = setup.start()
    setup.setQuota({ usedBytes: 0, limitBytes: 0, remaining: sealedSize(10) + 4 * MIB - 1 })
    await uploads.add(picked([file('ten.bytes!', '0123456789')]), null)
    await until(uploads, () => uploads.view().pause === 'quota')
    expect(uploads.view().jobs[0]).toMatchObject({ phase: 'queued', attempts: 0 })
    expect(setup.timers.filter(timer => timer.live).map(timer => timer.ms)).toEqual([300_000])
    expect(setup.put.calls()).toBe(0)
    setup.setQuota({ usedBytes: 0, limitBytes: 0, remaining: sealedSize(10) + 4 * MIB })
    uploads.resume()
    await until(uploads, () => phases(uploads)[0] === 'done')
    expect(setup.put.calls()).toBe(1)
  })
})

describe('a quota check before pausing', () => {
  const full = { usedBytes: 500, limitBytes: 500, remaining: 0 }

  test('one check covers new arrivals and cancellation while it waits', async () => {
    const setup = await rig()
    setup.setQuota(full)
    const check = Promise.withResolvers<void>()
    const refreshQuota = vi.fn(() => check.promise)
    const uploads = setup.start({ refreshQuota })
    await uploads.add(picked([file('first.txt')]), null)
    await uploads.add(picked([file('second.txt'), file('third.txt')]), null)
    uploads.cancel(uploads.view().jobs[0]!.id)
    expect(uploads.view().pause).toBe(null)
    expect(setup.put.calls()).toBe(0)
    expect(refreshQuota.mock.calls).toEqual([[{ reclaim: true }]])
    check.resolve()
    await until(uploads, () => uploads.view().pause !== null)
    expect(uploads.view().pause).toBe('quota')
    expect(phases(uploads)).toEqual(['cancelled', 'queued', 'queued'])
    expect(refreshQuota).toHaveBeenCalledTimes(1)
    expect(setup.timers.filter(timer => timer.live).map(timer => timer.ms)).toEqual([300_000])
  })

  test.for(['cancel', 'close'])('a late answer after %s cannot start a file or schedule a retry', async action => {
    const setup = await rig()
    setup.setQuota(full)
    const check = Promise.withResolvers<void>()
    const refreshQuota = vi.fn(() => check.promise)
    const uploads = setup.start({ refreshQuota })
    await uploads.add(picked([file('first.txt')]), null)
    expect(refreshQuota).toHaveBeenCalledTimes(1)
    if (action === 'cancel') uploads.cancel(uploads.view().jobs[0]!.id)
    else uploads.close()
    setup.setQuota({ usedBytes: 0, limitBytes: 8 * MIB, remaining: 8 * MIB })
    check.resolve()
    await new Promise(resolve => setTimeout(resolve))
    expect(setup.put.calls()).toBe(0)
    expect(uploads.view().pause).toBe(null)
    expect(setup.timers.filter(timer => timer.live)).toEqual([])
  })

  test('a lost connection waits for storage instead of reporting a full account', async () => {
    const setup = await rig()
    setup.setQuota(full)
    const refreshQuota = vi.fn(async () => {
      setup.setQuota(await setup.platform.files.quota())
    }).mockRejectedValueOnce(platformError('unavailable', 'Offline'))
    const uploads = setup.start({ refreshQuota })
    await uploads.add(picked([file('lost.txt')]), null)
    await until(uploads, () => uploads.view().pause !== null)
    expect(uploads.view()).toMatchObject({ pause: 'away', jobs: [{ phase: 'queued', attempts: 0 }] })
    expect(setup.put.calls()).toBe(0)
    expect(setup.timers.filter(timer => timer.live).map(timer => timer.ms)).toEqual([5_000])
    setup.fire(5_000)
    await until(uploads, () => phases(uploads)[0] === 'done')
    expect(setup.put.calls()).toBe(1)
  })

  test('a refusal while waiting for the first part keeps its own pause', async () => {
    const setup = await rig()
    const refreshQuota = vi.fn(async () => {})
    const uploads = setup.start({ refreshQuota })
    const release = setup.platform.hold('objects.put')
    await setup.server.setHourlyCreates(0)
    const first = file('first.txt')
    setup.setQuota({ ...full, remaining: sealedSize(first.size) + 4 * MIB })
    await uploads.add(picked([first, file('next.txt')]), null)
    release()
    await until(uploads, () => uploads.view().pause === 'rate')
    expect(refreshQuota).not.toHaveBeenCalled()
    expect(setup.put.calls()).toBe(1)
    expect(setup.timers.filter(timer => timer.live).map(timer => timer.ms)).toEqual([300_000])
  })
})

describe('the reserve with uploads in flight', () => {
  test('a recheck waits for both reservations, even when the balance changes in between', async () => {
    const setup = await rig()
    const first = file('one.bytes!', '0123456789')
    const cost = sealedSize(first.size)
    const remaining = 4 * MIB + 3 * cost - 1
    setup.setQuota({ usedBytes: 0, limitBytes: remaining, remaining })
    const refreshQuota = vi.fn(async () => {
      setup.setQuota({ usedBytes: 2 * cost, limitBytes: remaining, remaining: remaining - 2 * cost })
    })
    const progress: ((loaded: number) => void)[] = []
    setup.backends.set(FKN_BACKEND, {
      ...setup.put.backend,
      put: (_, options) => {
        progress.push(options!.onProgress!)
        return new Promise(() => {})
      },
    })
    const uploads = setup.start({ refreshQuota })
    await uploads.add(picked([first, file('two.bytes!'), file('tri.bytes!')]), null)
    expect(refreshQuota).not.toHaveBeenCalled()
    setup.setQuota({ usedBytes: cost, limitBytes: remaining, remaining: remaining - cost })
    progress[0]!(1)
    expect(refreshQuota).not.toHaveBeenCalled()
    expect(progress).toHaveLength(2)
    progress[1]!(1)
    await until(uploads, () => !!uploads.view().pause || phases(uploads)[2] === 'uploading')
    expect(uploads.view().pause).toBe('quota')
    expect(phases(uploads)).toEqual(['uploading', 'uploading', 'queued'])
    expect(refreshQuota.mock.calls).toEqual([[{ reclaim: true }]])
  })

  test('a put with no progress report releases the check when it ends', async () => {
    const setup = await rig()
    setup.backends.set(FKN_BACKEND, {
      ...setup.put.backend,
      put: (data, options) => setup.put.backend.put(data, { ...options, onProgress: undefined }),
    })
    const first = file('one.bytes!')
    setup.setQuota({ usedBytes: 0, limitBytes: 0, remaining: 4 * MIB + sealedSize(first.size) })
    const release = setup.platform.hold('objects.put')
    const refreshQuota = vi.fn(async () => {
      setup.setQuota(await setup.platform.files.quota())
    })
    const uploads = setup.start({ refreshQuota })
    await uploads.add(picked([first, file('two.bytes!')]), null)
    expect(phases(uploads)).toEqual(['uploading', 'queued'])
    release()
    await until(uploads, () => phases(uploads).every(phase => phase === 'done'))
    expect(refreshQuota).toHaveBeenCalledWith({ reclaim: true })
    expect(setup.put.calls()).toBe(2)
  })

  test('a put still running counts against the room left', async () => {
    const setup = await rig()
    const uploads = setup.start({ refreshQuota: async () => {
      // The updated remaining amount already excludes the first upload.
      setup.setQuota({ usedBytes: 0, limitBytes: 0, remaining: sealedSize(10) + 4 * MIB - 1 })
    } })
    let calls = 0
    setup.backends.set(FKN_BACKEND, {
      ...setup.put.backend,
      put: (_, options) => {
        calls++
        options?.onProgress?.(1)
        return new Promise(() => {})
      },
    })
    setup.setQuota({ usedBytes: 0, limitBytes: 0, remaining: 2 * sealedSize(10) + 4 * MIB - 1 })
    await uploads.add(picked([file('one.bytes!', '0123456789'), file('two.bytes!', '0123456789')]), null)
    await until(uploads, () => uploads.view().pause === 'quota')
    expect(uploads.view().pause).toBe('quota')
    expect(calls).toBe(1)
    expect(phases(uploads)).toEqual(['uploading', 'queued'])
    // FKN counts a file from its start, so what it says from now on has the first one taken off already.
    setup.setQuota({ usedBytes: 0, limitBytes: 0, remaining: sealedSize(10) + 4 * MIB })
    uploads.resume()
    expect(uploads.view().pause).toBe(null)
    expect(phases(uploads)).toEqual(['uploading', 'uploading'])
  })
})

describe('failures', () => {
  test('two failures are retried, then the upload succeeds', async () => {
    const setup = await rig({ failures: 2 })
    const uploads = setup.start()
    await uploads.add(picked([file('a.txt')]), null)
    await until(uploads, () => phases(uploads)[0] === 'done')
    expect(setup.put.calls()).toBe(3)
    expect(uploads.view().jobs[0]?.attempts).toBe(2)
  })

  test('three failures leave it failed until retry', async () => {
    const setup = await rig({ failures: 3 })
    const uploads = setup.start()
    await uploads.add(picked([file('a.txt')]), null)
    await until(uploads, () => phases(uploads)[0] === 'failed')
    expect(uploads.view().jobs[0]?.error).toBe('unavailable')
    expect(setup.put.calls()).toBe(3)
    expect((await setup.journal.all()).map(stored => stored.job.phase)).toEqual(['failed'])
    uploads.retry(uploads.view().jobs[0]!.id)
    await until(uploads, () => phases(uploads)[0] === 'done')
    expect(setup.put.calls()).toBe(4)
  })
})

describe('a storage that does not answer', () => {
  const noNetwork = () => Promise.reject(platformError('unavailable', 'No network.'))

  /** An upload runner over FKN storage behind a network that `setAway` takes away and gives back. */
  const behindNetwork = async () => {
    const setup = await rig()
    let isAway = true
    let tries = 0
    setup.backends.set(FKN_BACKEND, {
      ...setup.put.backend,
      put: (...given) => {
        tries++
        return isAway ? noNetwork() : setup.put.backend.put(...given)
      },
    })
    const uploads = setup.start({ refreshQuota: () => (isAway ? noNetwork() : Promise.resolve()) })
    const next = () => new Promise<void>(resolve => {
      const stop = uploads.subscribe(() => {
        stop()
        resolve()
      })
    })
    return {
      setup,
      uploads,
      tries: () => tries,
      setAway: (next: boolean) => {
        isAway = next
      },
      /** Resolves once the look that `run` starts has been answered. */
      looked: async (run: () => void) => {
        const answered = next()
        run()
        await answered
      },
    }
  }

  test('counts no try and holds every file, is asked less and less often, and they go on by themselves once it answers', async () => {
    const { setup, uploads, tries, setAway, looked } = await behindNetwork()
    const waits = { pause: 'away', jobs: Array.from({ length: 5 }, () => ({ phase: 'queued', attempts: 0 })) }
    await uploads.add(picked(Array.from({ length: 5 }, (_, index) => file(`${index}.jpg`))), null)
    await atRest(uploads)
    expect(uploads.view()).toMatchObject(waits)
    for (const wait of [5_000, 10_000, 20_000, 40_000, 60_000, 60_000]) {
      expect(setup.timers.filter(timer => timer.live).map(timer => timer.ms)).toEqual([wait])
      await looked(() => setup.fire(wait))
      expect(uploads.view()).toMatchObject(waits)
    }
    expect(tries()).toBe(3)
    setAway(false)
    setup.fire(60_000)
    await until(uploads, () => phases(uploads).every(phase => phase === 'done'))
    expect(tries()).toBe(8)
  })

  test('is asked by resume() before any file is tried again', async () => {
    const { uploads, tries, setAway, looked } = await behindNetwork()
    await uploads.add(picked([file('a.txt')]), null)
    await atRest(uploads)
    await looked(uploads.resume)
    expect(uploads.view()).toMatchObject({ pause: 'away', jobs: [{ phase: 'queued' }] })
    expect(tries()).toBe(1)
    setAway(false)
    uploads.resume()
    await until(uploads, () => phases(uploads)[0] === 'done')
    expect(tries()).toBe(2)
  })

  test('is not asked again for a file cancelled while the first question was open', async () => {
    const setup = await rig()
    setup.backends.set(FKN_BACKEND, { ...setup.put.backend, put: noNetwork })
    const asked = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<void>()
    const uploads = setup.start({
      refreshQuota: () => {
        asked.resolve()
        return answer.promise
      },
    })
    await uploads.add(picked([file('a.txt')]), null)
    await asked.promise
    uploads.cancel(uploads.view().jobs[0]!.id)
    answer.reject(platformError('unavailable', 'No network.'))
    await new Promise(resolve => setTimeout(resolve))
    expect(uploads.view()).toMatchObject({ pause: null, jobs: [{ phase: 'cancelled' }] })
    expect(setup.timers.filter(timer => timer.live)).toEqual([])
  })

  test('a refusal is an answer, so the file that failed is tried three times and then failed', async () => {
    const setup = await rig()
    setup.backends.set(FKN_BACKEND, { ...setup.put.backend, put: noNetwork })
    const uploads = setup.start({ refreshQuota: () => Promise.reject(platformError('not-connected', 'Signed out.')) })
    await uploads.add(picked([file('a.txt')]), null)
    await until(uploads, () => phases(uploads)[0] === 'failed')
    expect(uploads.view()).toMatchObject({ pause: null, jobs: [{ error: 'unavailable' }] })
  })

  test('is not looked for any more after close()', async () => {
    const setup = await rig()
    setup.backends.set(FKN_BACKEND, { ...setup.put.backend, put: noNetwork })
    const asked = Promise.withResolvers<void>()
    let looks = 0
    const uploads = setup.start({ refreshQuota: () => (looks++ ? asked.promise : noNetwork()) })
    await uploads.add(picked([file('a.txt')]), null)
    await atRest(uploads)
    expect(uploads.view().pause).toBe('away')
    setup.fire(5_000)
    uploads.close()
    asked.reject(new Error('No network.'))
    await new Promise(resolve => setTimeout(resolve))
    expect(looks).toBe(2)
    expect(setup.timers.filter(timer => timer.live)).toEqual([])
  })
})

describe('cancel', () => {
  test('a queued job never starts', async () => {
    const setup = await rig()
    const release = setup.platform.hold('objects.put')
    const uploads = setup.start()
    await uploads.add(picked(['a', 'b', 'c', 'd'].map(name => file(name))), null)
    uploads.cancel(uploads.view().jobs[3]!.id)
    expect(phases(uploads)).toEqual(['uploading', 'uploading', 'uploading', 'cancelled'])
    release()
    await until(uploads, () => phases(uploads).slice(0, 3).every(phase => phase === 'done'))
    expect(setup.put.calls()).toBe(3)
    expect(named(setup.library, 'd')).toEqual([])
  })

  test('an upload in flight is aborted, not failed', async () => {
    const setup = await rig()
    const release = setup.platform.hold('objects.put')
    const uploads = setup.start()
    await uploads.add(picked([file('a')]), null)
    uploads.cancel(uploads.view().jobs[0]!.id)
    release()
    await setup.put.settled()
    expect(phases(uploads)).toEqual(['cancelled'])
    expect(setup.server.objectUrls(ACCOUNT)).toEqual([])
    expect(await setup.journal.all()).toEqual([])
  })

  test('a stored copy not yet committed is removed', async () => {
    const setup = await rig()
    let open = () => {}
    const held = new Promise<void>(resolve => {
      open = resolve
    })
    let arrived = () => {}
    const atStored = new Promise<void>(resolve => {
      arrived = resolve
    })
    const journal = setup.journal
    const uploads = setup.start({
      journal: {
        ...journal,
        put: async stored => {
          if (stored.job.phase === 'stored') {
            arrived()
            await held
          }
          return journal.put(stored)
        },
      },
    })
    await uploads.add(picked([file('a')]), null)
    await atStored
    expect(setup.server.objectUrls(ACCOUNT)).toHaveLength(1)
    uploads.cancel(uploads.view().jobs[0]!.id)
    await setup.put.removed
    expect(setup.server.objectUrls(ACCOUNT)).toEqual([])
    open()
    expect(phases(uploads)).toEqual(['cancelled'])
    expect(named(setup.library, 'a')).toEqual([])
  })

  test('a stored copy whose commit is waiting goes only after a later deletion is stored', async () => {
    const shared = world()
    let writes: ReturnType<typeof gate> | null = null
    const setup = await rig({
      shared,
      files: files => {
        writes = gate(files, 'write', path => path.startsWith('v2/log/'))
        return writes.files
      },
    })
    const uploads = setup.start()
    await uploads.add(picked([file('a')]), null)
    await until(uploads, () => phases(uploads)[0] === 'stored')
    await writes!.arrived
    uploads.cancel(uploads.view().jobs[0]!.id)
    expect(setup.server.objectUrls(ACCOUNT)).toHaveLength(1)
    let removedEarly = false
    void setup.put.removed.then(() => {
      removedEarly = writes!.writes.filter(path => path.startsWith('v2/log/')).length < 2
    })
    writes!.release()
    await setup.put.removed
    expect(removedEarly).toBe(false)
    expect(setup.server.objectUrls(ACCOUNT)).toEqual([])
    const other = await setup.look()
    expect(named(other, 'a')).toEqual([])
    expect(other.view().contents.size).toBe(0)
  })
})

describe('folders', () => {
  test('paths make each folder once, in one commit, and reuse a live one', async () => {
    const setup = await rig()
    const uploads = setup.start()
    await uploads.add([
      { file: file('1.txt'), path: ['A', 'B'] },
      { file: file('2.txt'), path: ['A', 'B'] },
      { file: file('3.txt'), path: ['A'] },
    ], null)
    await until(uploads, () => phases(uploads).every(phase => phase === 'done'))
    const folders = () => [...setup.library.view().nodes.values()].filter(node => !('contentId' in node))
    expect(folders().map(node => node.name).sort()).toEqual(['A', 'B'])
    const a = folders().find(node => node.name === 'A')!
    const b = folders().find(node => node.name === 'B')!
    expect(b.parentId).toBe(a.id)
    expect(named(setup.library, '1.txt')[0]?.parentId).toBe(b.id)
    expect(named(setup.library, '3.txt')[0]?.parentId).toBe(a.id)
    await uploads.add([{ file: file('4.txt'), path: ['A'] }], null)
    await until(uploads, () => phases(uploads).every(phase => phase === 'done'))
    expect(folders()).toHaveLength(2)
    expect(named(setup.library, '4.txt')[0]?.parentId).toBe(a.id)
    await setup.library.commit([{ e: 'folder', id: a.id, g: 'trash', v: 1 }])
    await uploads.add([{ file: file('5.txt'), path: ['A'] }], null)
    expect(folders()).toHaveLength(3)
  })

  test('a parent folder that went away puts the file at the root', async () => {
    const setup = await rig()
    await setup.library.commit(folder('target', 'Target'))
    const release = setup.platform.hold('objects.put')
    const uploads = setup.start()
    await uploads.add(picked([file('a.txt'), file('b.txt')]), 'target')
    await setup.library.commit([{ e: 'folder', id: 'target', g: 'trash', v: 1 }])
    release()
    await until(uploads, () => phases(uploads).every(phase => phase === 'done'))
    expect(named(setup.library, 'a.txt')[0]?.parentId).toBe(null)
    expect(named(setup.library, 'b.txt')[0]?.parentId).toBe(null)
  })
})
