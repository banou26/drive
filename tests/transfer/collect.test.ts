// Collection removes bytes no file names, so everything that might still name them has to keep them.
import type { StoredJob } from '../../src/transfer/journal'

import { describe, expect, test } from 'vite-plus/test'

import { createFknBackend } from '../../src/backends/fkn'
import { FKN_BACKEND } from '../../src/domain/types'
import { collect } from '../../src/transfer/collect'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { ACCOUNT, gate, world } from '../library/helpers'

const WEEK = 7 * 24 * 60 * 60 * 1000

const setup = async () => {
  const shared = world()
  const platform = shared.device()
  const writes = gate(platform.files, 'write', path => path.startsWith('v2/log/'))
  const library = shared.open(writes.files)
  const backends = new Map([[FKN_BACKEND, createFknBackend(platform.objects)]])
  const journal = createMemoryJobStore()
  const put = (text: string) => backends.get(FKN_BACKEND)!.put(new Blob([text]))
  const jobOf = (stored: Awaited<ReturnType<typeof put>>): StoredJob => ({
    job: {
      id: 'j', owner: 'tab-x', nodeId: 'n', contentId: 'c', parentId: null, name: 'x', size: 1, mime: 'text/plain',
      modifiedAt: 1, addedAt: 1, phase: 'stored', loaded: 1, attempts: 0, error: null, stored,
    },
  })
  return { ...shared, platform, writes, library, backends, journal, put, jobOf, parts: { library, backends, journal } }
}

describe('collect', () => {
  test('removes only ready, old copies that nothing references', async () => {
    const env = await setup()
    env.writes.release()
    await env.library.sync()
    const referenced = await env.put('in a file')
    const journaled = await env.put('in the journal')
    const orphan = await env.put('nobody')
    void env.platform.objects.put(new ReadableStream({ start: () => {} }), { size: 9 })
    for (let step = 0; step < 50 && env.server.objectUrls(ACCOUNT).length < 4; step++) await Promise.resolve()
    await env.server.advance(WEEK)
    const young = await env.put('just now')
    const { backendId, ...replica } = referenced.replica
    await env.library.commit([
      { e: 'content', id: 'c1', g: 'blob', v: { size: 9, mime: 'text/plain', key: referenced.key } },
      { e: 'content', id: 'c1', g: 'replica', k: backendId, v: replica },
    ])
    await env.journal.put(env.jobOf(journaled))
    const before = env.server.objectUrls(ACCOUNT)
    expect(before).toHaveLength(5)
    expect(await collect(env.parts, env.server.time())).toBe(1)
    const after = env.server.objectUrls(ACCOUNT)
    expect(after).not.toContain(orphan.replica.locator)
    expect(after).toContain(referenced.replica.locator)
    expect(after).toContain(journaled.replica.locator)
    expect(after).toContain(young.replica.locator)
    expect(after).toHaveLength(4)
  })

  test('a copy exactly a day old goes, one a millisecond younger stays', async () => {
    const env = await setup()
    env.writes.release()
    await env.library.sync()
    const copy = await env.put('x')
    const created = env.server.state.objects.get(copy.replica.locator)!.created
    expect(await collect(env.parts, created + WEEK - 1)).toBe(0)
    expect(await collect(env.parts, created + WEEK)).toBe(1)
  })

  test('refuses while the library is not ready', async () => {
    const env = await setup()
    env.writes.release()
    await env.put('orphan')
    expect(env.library.status()).toBe('loading')
    expect(await collect(env.parts, env.server.time() + 2 * WEEK)).toBe(0)
    expect(env.server.objectUrls(ACCOUNT)).toHaveLength(1)
  })

  test('refuses while ops wait to be stored', async () => {
    const env = await setup()
    await env.library.sync()
    await env.put('orphan')
    const pending = env.library.commit([{ e: 'folder', id: 'f', g: 'born', v: 1 }])
    await env.writes.arrived
    expect(env.library.pending()).toBe(true)
    expect(await collect(env.parts, env.server.time() + 2 * WEEK)).toBe(0)
    expect(env.server.objectUrls(ACCOUNT)).toHaveLength(1)
    env.writes.release()
    await pending
    expect(await collect(env.parts, env.server.time() + 2 * WEEK)).toBe(1)
  })
})
