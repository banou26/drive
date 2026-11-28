import type { Backend } from '../../src/backends/port'

import { describe, expect, test } from 'vite-plus/test'

import { createProviders } from '../../src/app/providers'
import { openContent } from '../../src/backends/open'
import { FKN_BACKEND } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { missingCopies } from '../../src/transfer/policy'
import { ACCOUNT, KEY } from '../library/helpers'
import { dav, pathsOf, replicaOn, storageWorld } from '../transfer/storage-rig'

const setup = async () => {
  const w = storageWorld()
  const d = await w.device()
  const removed: Array<{ backendId: string, locator: string }> = []
  const providers = createProviders({
    ...d.parts,
    health: d.health,
    onRemoved: (backendId, locator) => removed.push({ backendId, locator }),
  })
  return { w, d, providers, removed }
}

describe('providers', () => {
  test('checking backs up to a provider and unchecking deletes the remote copy without reconciler re-upload', async () => {
    const { w, d, providers, removed } = await setup()
    const box = await d.storage.add(dav('Box', true))
    await d.addFile('f1', 'report.txt', 'hello world', [FKN_BACKEND])
    const fknReplica = replicaOn(d.library, 'c-f1', FKN_BACKEND)
    expect(fknReplica).toBeDefined()

    await providers.set('f1', box, true)
    const boxReplica = replicaOn(d.library, 'c-f1', box)
    expect(boxReplica).toBeDefined()
    expect(w.storeOf(box).objects.has(boxReplica?.locator ?? '')).toBe(true)

    await providers.set('f1', FKN_BACKEND, false)
    expect(replicaOn(d.library, 'c-f1', FKN_BACKEND)).toBeUndefined()
    expect(w.server.objectUrls(ACCOUNT)).not.toContain(fknReplica?.locator ?? '')
    expect(removed).toEqual([{ backendId: FKN_BACKEND, locator: fknReplica?.locator ?? '' }])
    expect(d.library.view().contents.get('c-f1')?.omitted).toEqual([FKN_BACKEND])
    expect(missingCopies(d.library.view())).toEqual([])

    await d.pass()
    expect(replicaOn(d.library, 'c-f1', FKN_BACKEND)).toBeUndefined()
    expect(await d.read('report.txt')).toBe('hello world')

    await providers.set('f1', FKN_BACKEND, true)
    expect(replicaOn(d.library, 'c-f1', FKN_BACKEND)).toBeDefined()
    expect(d.library.view().contents.get('c-f1')?.omitted).toBeUndefined()
  })

  test('refuses removing the last remaining provider and keeps the remote copy intact', async () => {
    const { w, d, providers } = await setup()
    await d.addFile('f1', 'sole.txt', 'keep', [FKN_BACKEND])
    const before = w.server.objectUrls(ACCOUNT)

    await expect(providers.set('f1', FKN_BACKEND, false)).rejects.toThrow('at least one storage')
    expect(replicaOn(d.library, 'c-f1', FKN_BACKEND)).toBeDefined()
    expect(w.server.objectUrls(ACCOUNT)).toEqual(before)
  })

  test('refuses removing FKN when a live share exposes the content', async () => {
    const { d, providers } = await setup()
    const box = await d.storage.add(dav('Box', true))
    await d.addFile('f1', 'shared.txt', 'public', [FKN_BACKEND, box])
    const fknReplica = replicaOn(d.library, 'c-f1', FKN_BACKEND)
    expect(fknReplica).toBeDefined()
    if (!fknReplica) return
    await d.library.commit([
      {
        e: 'share',
        id: 's1',
        g: 'info',
        v: {
          kind: 'folder',
          target: 'd1',
          name: 'Share',
          madeAt: 1,
          count: 1,
          manifest: { locator: fknReplica.locator, key: KEY },
          pack: null,
          exposed: [['c-f1', fknReplica.locator]],
        },
      },
    ])

    await expect(providers.set('f1', FKN_BACKEND, false)).rejects.toThrow('Stop sharing')
    expect(replicaOn(d.library, 'c-f1', FKN_BACKEND)).toBeDefined()
  })

  test('serializes concurrent unchecks so the last remaining copy cannot be removed', async () => {
    const { w, d, providers } = await setup()
    const box = await d.storage.add(dav('Box', true))
    await d.addFile('f1', 'race.txt', 'safe', [FKN_BACKEND, box])

    let release: () => void = () => {}
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    d.wraps.set(box, (backend: Backend) => ({
      ...backend,
      remove: async replica => {
        await held
        return backend.remove(replica)
      },
    }))

    const first = providers.set('f1', box, false)
    const second = providers.set('f1', FKN_BACKEND, false)
    release()

    const [firstResult, secondResult] = await Promise.allSettled([first, second])
    expect(firstResult.status).toBe('fulfilled')
    expect(secondResult.status).toBe('rejected')
    expect(pathsOf(w.storeOf(box))).toEqual([])
    expect(replicaOn(d.library, 'c-f1', FKN_BACKEND)).toBeDefined()
    const content = d.library.view().contents.get('c-f1')
    expect(content).toBeDefined()
    if (content) {
      const src = await openContent(d.backends(), content)
      expect(await new Response(src.read(0, 4)).text()).toBe('safe')
    }
  })

  test('keeps remote bytes and library state intact when library commit rejects', async () => {
    const { w, d, providers, removed } = await setup()
    const box = await d.storage.add(dav('Box', true))
    await d.addFile('f1', 'commit-fail.txt', 'stay', [FKN_BACKEND, box])
    const boxLocator = replicaOn(d.library, 'c-f1', box)?.locator
    let remoteRemoved = false
    d.wraps.set(box, (backend: Backend) => ({
      ...backend,
      remove: async replica => {
        remoteRemoved = true
        return backend.remove(replica)
      },
    }))
    const originalCommit = d.library.commit
    d.library.commit = () => Promise.reject(new Error('offline'))

    await expect(providers.set('f1', box, false)).rejects.toThrow('offline')
    d.library.commit = originalCommit
    expect(remoteRemoved).toBe(false)
    expect(w.storeOf(box).objects.has(boxLocator ?? '')).toBe(true)
    expect(replicaOn(d.library, 'c-f1', box)).toBeDefined()
    expect(d.library.view().contents.get('c-f1')?.omitted).toBeUndefined()
    expect(removed).toEqual([])
  })

  test('keeps replica removed and omit committed if best-effort remote delete rejects after commit', async () => {
    const { d, providers, removed } = await setup()
    const box = await d.storage.add(dav('Box', true))
    await d.addFile('f1', 'err.txt', 'stay', [FKN_BACKEND, box])
    d.wraps.set(box, (backend: Backend) => ({
      ...backend,
      remove: () => Promise.reject(platformError('unavailable', 'offline')),
    }))

    await providers.set('f1', box, false)
    expect(replicaOn(d.library, 'c-f1', box)).toBeUndefined()
    expect(d.library.view().contents.get('c-f1')?.omitted).toEqual([box])
    expect(missingCopies(d.library.view())).toEqual([])
    expect(removed).toEqual([])
  })
})
