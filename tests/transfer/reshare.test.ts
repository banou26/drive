// A key handed out in a link cannot be taken back, so ending a share stores the bytes again under a new key, and the
// old copy goes only once the new key is stored, so the file always has a copy it can open.
import type { Draft } from '../../src/domain/ops'

import { describe, expect, test } from 'vite-plus/test'

import { createFknBackend } from '../../src/backends/fkn'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { stopSharing } from '../../src/transfer/reshare'
import { ACCOUNT, gate, world } from '../library/helpers'
import { textOf } from './helpers'

const TEXT = 'shared bytes'

const setup = async () => {
  const shared = world()
  const platform = shared.device()
  const writes = gate(platform.files, 'write', path => path.startsWith('v2/log/'))
  const library = shared.open(writes.files)
  await library.sync()
  const backends = new Map([[FKN_BACKEND, createFknBackend(platform.objects)]])
  const { replica: { backendId, ...replica }, key } = await backends.get(FKN_BACKEND)!.put(new Blob([TEXT]))
  const drafts: Draft[] = [
    { e: 'content', id: 'c1', g: 'blob', v: { size: TEXT.length, mime: 'text/plain', key } },
    { e: 'content', id: 'c1', g: 'replica', k: backendId, v: replica },
    { e: 'file', id: 'f1', g: 'born', v: 1 },
    { e: 'file', id: 'f1', g: 'name', v: 'a.txt' },
    { e: 'file', id: 'f1', g: 'parent', v: null },
    { e: 'file', id: 'f1', g: 'body', v: { contentId: 'c1', modifiedAt: 1 } },
    { e: 'file', id: 'f1', g: 'share', v: 1_000 },
  ]
  const committing = library.commit(drafts)
  await writes.arrived
  writes.release()
  await committing
  const content = () => library.view().contents.get('c1')!
  return {
    ...shared,
    platform,
    writes,
    library,
    backends,
    parts: { library, backends },
    old: { locator: replica.locator, key },
    content,
    sharedAt: () => {
      const node = library.view().nodes.get('f1')
      return node && isFile(node) ? node.sharedAt : undefined
    },
    objects: () => shared.server.objectUrls(ACCOUNT),
  }
}

const firstRead = (stream: ReadableStream<Uint8Array>) => stream.getReader().read()

describe('stopSharing', () => {
  test('the file is unshared under a new key and the old link object is gone', async () => {
    const rig = await setup()
    await stopSharing(rig.parts, 'f1')
    const content = rig.content()
    const locator = content.replicas[0]!.locator
    expect(rig.sharedAt()).toBe(null)
    expect(content.key).not.toBe(rig.old.key)
    expect(locator).not.toBe(rig.old.locator)
    expect(rig.objects()).toEqual([locator])
    expect(rig.server.state.objects.has(rig.old.locator)).toBe(false)
    expect(content).toMatchObject({ size: TEXT.length, mime: 'text/plain' })
    expect(content.replicas).toHaveLength(1)
    expect(await textOf(rig.library, rig.backends, 'a.txt')).toBe(TEXT)
    await expect(firstRead((await rig.platform.objects.get(locator, rig.old.key)).stream())).rejects.toMatchObject({ code: 'integrity' })
  })

  test('the new state is stored before the old copy is removed', async () => {
    const rig = await setup()
    const writes = gate(rig.platform.files, 'write', path => path.startsWith('v2/log/'))
    const library = rig.open(writes.files)
    await library.sync()
    const stopping = stopSharing({ library, backends: rig.backends }, 'f1')
    await writes.arrived
    expect(rig.server.state.objects.has(rig.old.locator)).toBe(true)
    expect(rig.objects()).toHaveLength(2)
    writes.release()
    await stopping
    expect(rig.server.state.objects.has(rig.old.locator)).toBe(false)
    expect(rig.objects()).toHaveLength(1)
  })

  test('a put refused for quota stores nothing and leaves the file shared and readable', async () => {
    const rig = await setup()
    await rig.server.setQuotaLimit(rig.server.usedBytes(ACCOUNT) + 10)
    const logged = rig.writes.writes.length
    await expect(stopSharing(rig.parts, 'f1')).rejects.toMatchObject({ code: 'quota' })
    expect(rig.sharedAt()).toBe(1_000)
    expect(rig.content().key).toBe(rig.old.key)
    expect(rig.objects()).toEqual([rig.old.locator])
    expect(rig.writes.writes.length).toBe(logged)
    expect(rig.library.pending()).toBe(false)
    expect(await textOf(rig.library, rig.backends, 'a.txt')).toBe(TEXT)
  })

  test('another device sees the file unshared and reads it after sync', async () => {
    const rig = await setup()
    await stopSharing(rig.parts, 'f1')
    const other = await rig.look()
    const node = other.view().nodes.get('f1')
    expect(node && isFile(node) && node.sharedAt).toBe(null)
    const backends = new Map([[FKN_BACKEND, createFknBackend(rig.device().objects)]])
    expect(await textOf(other, backends, 'a.txt')).toBe(TEXT)
  })

  test('a file that is not shared is left as it is', async () => {
    const rig = await setup()
    await stopSharing(rig.parts, 'f1')
    const key = rig.content().key
    await stopSharing(rig.parts, 'f1')
    expect(rig.content().key).toBe(key)
    expect(rig.objects()).toHaveLength(1)
  })
})
