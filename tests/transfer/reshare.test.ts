// A key handed out in a link cannot be taken back, so ending a share stores the FKN copy again under a key of its own,
// the old copy goes only once that key is stored, and every other copy still opens with the content's key.
import type { Draft } from '../../src/domain/ops'

import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { createExternalBackend } from '../../src/backends/external'
import { createFknBackend } from '../../src/backends/fkn'
import { openContent } from '../../src/backends/open'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { stopSharing } from '../../src/transfer/reshare'
import { linkOf } from '../../src/ui/sharing/share-link'
import { createMemoryStore } from '../fake/raw'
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
    parts: { library, backends: () => backends },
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

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('stopSharing', () => {
  test('the file is unshared, its FKN copy under a key of its own, and the old link object is gone', async () => {
    const rig = await setup()
    await stopSharing(rig.parts, 'f1')
    const content = rig.content()
    const { locator, key } = content.replicas[0]!
    expect(rig.sharedAt()).toBe(null)
    expect(content.key).toBe(rig.old.key)
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(key).not.toBe(rig.old.key)
    expect(locator).not.toBe(rig.old.locator)
    expect(rig.objects()).toEqual([locator])
    expect(rig.server.state.objects.has(rig.old.locator)).toBe(false)
    expect(content).toMatchObject({ size: TEXT.length, mime: 'text/plain' })
    expect(content.replicas).toHaveLength(1)
    expect(await textOf(rig.library, rig.backends, 'a.txt')).toBe(TEXT)
    await expect(firstRead((await rig.platform.objects.get(locator, rig.old.key)).stream())).rejects.toMatchObject({ code: 'integrity' })
    expect(new TextDecoder().decode((await firstRead((await rig.platform.objects.get(locator, key!)).stream())).value)).toBe(TEXT)
  })

  test('another copy of the content still opens with the content key, and the new link carries the copy key', async () => {
    const rig = await setup()
    const memory = createMemoryStore()
    const entry = { id: 'b1', kind: 'local', name: 'Disk', encrypted: true, mirror: false } as const
    const external = createExternalBackend(entry, memory.store)
    const { replica: { backendId, ...replica } } = await external.put(new Blob([TEXT]), { key: rig.old.key })
    await rig.library.commit([{ e: 'content', id: 'c1', g: 'replica', k: backendId, v: replica }])
    await stopSharing(rig.parts, 'f1')
    const content = rig.content()
    expect(content.replicas.map(each => each.backendId)).toEqual(['fkn', 'b1'])
    const opened = await openContent(new Map([['b1', external]]), content)
    expect(new TextDecoder().decode((await firstRead(opened.read(0, TEXT.length))).value)).toBe(TEXT)
    expect(await textOf(rig.library, rig.backends, 'a.txt')).toBe(TEXT)
    vi.stubGlobal('location', { origin: 'https://drive.example' })
    await rig.library.commit([{ e: 'file', id: 'f1', g: 'share', v: 2_000 }])
    expect(linkOf(rig.library.view(), 'f1')?.split('#')[1]?.split('.')[0]).toBe(content.replicas[0]!.key)
    await stopSharing(rig.parts, 'f1')
    expect(rig.content().replicas[0]!.key).not.toBe(content.replicas[0]!.key)
    expect(await textOf(rig.library, rig.backends, 'a.txt')).toBe(TEXT)
  })

  test('the new state is stored before the old copy is removed', async () => {
    const rig = await setup()
    const writes = gate(rig.platform.files, 'write', path => path.startsWith('v2/log/'))
    const library = rig.open(writes.files)
    await library.sync()
    const stopping = stopSharing({ library, backends: () => rig.backends }, 'f1')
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
    expect(rig.content().replicas[0]!.key).toBeUndefined()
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
    const key = rig.content().replicas[0]!.key
    await stopSharing(rig.parts, 'f1')
    expect(rig.content().replicas[0]!.key).toBe(key)
    expect(rig.objects()).toHaveLength(1)
  })
})
