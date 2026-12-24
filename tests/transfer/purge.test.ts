// Removing bytes cannot be undone, so a purge only says which are to go, and only of bytes nothing else uses.
import type { Draft } from '../../src/domain/ops'

import { describe, expect, test } from 'vite-plus/test'

import { createFknBackend } from '../../src/backends/fkn'
import { changedId } from '../../src/domain/share-manifest'
import { FKN_BACKEND, PACK_MIME, TRASH_RETENTION_MS } from '../../src/domain/types'
import { isLeaving, leavingContents } from '../../src/transfer/policy'
import { purge, sweepTrash } from '../../src/transfer/purge'
import { ACCOUNT, folder, gate, KEY, world } from '../library/helpers'
import { textOf } from './helpers'

const setup = async () => {
  const shared = world()
  const platform = shared.device()
  const writes = gate(platform.files, 'write', () => false)
  const library = shared.open(writes.files)
  await library.sync()
  const backends = new Map([[FKN_BACKEND, createFknBackend(platform.objects)]])
  const stored = async (contentId: string, text: string, mime = 'text/plain'): Promise<Draft[]> => {
    const { replica: { backendId, ...replica }, key } = await backends.get(FKN_BACKEND)!.put(new Blob([text]))
    return [
      { e: 'content', id: contentId, g: 'blob', v: { size: text.length, mime, key } },
      { e: 'content', id: contentId, g: 'replica', k: backendId, v: replica },
    ]
  }
  const node = (id: string, name: string, parent: string | null, contentId: string): Draft[] => [
    { e: 'file', id, g: 'born', v: 1 },
    { e: 'file', id, g: 'name', v: name },
    { e: 'file', id, g: 'parent', v: parent },
    { e: 'file', id, g: 'body', v: { contentId, modifiedAt: 1 } },
  ]
  return { ...shared, platform, writes, library, backends: () => backends, stored, node, objects: () => shared.server.objectUrls(ACCOUNT) }
}

describe('purge', () => {
  test('ends the files under a folder, marks what they were made of, and ends what is stored nowhere', async () => {
    const parts = await setup()
    await parts.library.commit([
      ...folder('d', 'D'),
      ...await parts.stored('c1', 'one'),
      ...parts.node('f1', 'one.txt', 'd', 'c1'),
      { e: 'content', id: 'c2', g: 'blob', v: { size: 3, mime: 'text/plain', key: KEY } },
      ...parts.node('f2', 'two.txt', 'd', 'c2'),
    ])
    await purge(parts, ['d'])
    const { nodes, contents } = (await parts.look()).view()
    expect([nodes.size, [...contents.keys()]]).toEqual([0, ['c1']])
    expect([...leavingContents((await parts.look()).view())]).toEqual(['c1'])
    expect(parts.objects()).toHaveLength(1)
  })

  test('a content another node still uses keeps its bytes, and neither it nor its pictures are marked', async () => {
    const parts = await setup()
    await parts.library.commit([
      ...folder('d', 'D'),
      ...await parts.stored('shared', 'both'),
      ...await parts.stored('pack', 'pictures', PACK_MIME),
      { e: 'content', id: 'shared', g: 'thumbs', v: { grid: { pack: 'pack', offset: 0, length: 8 }, tint: '#102030' } },
      ...parts.node('inside', 'in.txt', 'd', 'shared'),
      ...parts.node('outside', 'out.txt', null, 'shared'),
    ])
    await purge(parts, ['d'])
    expect(parts.library.view().nodes.has('inside')).toBe(false)
    expect([...parts.library.view().contents.values()].filter(isLeaving)).toEqual([])
    expect(await textOf(parts.library, parts.backends(), 'out.txt')).toBe('both')
  })

  test('a version that another one came before waits for its computer as long as a file in the trash, unless its file is deleted', async () => {
    const parts = await setup()
    const [awaited, current] = [changedId('c1', 'aaaaaaaa'), changedId('c1', 'bbbbbbbb')]
    await parts.library.commit([...await parts.stored(awaited, 'one'), ...await parts.stored(current, 'two'), ...parts.node('f1', 'a.txt', null, current)])
    await purge(parts, [])
    expect(leavingContents(parts.library.view()).size).toBe(0)
    await purge(parts, ['f1'])
    expect([...leavingContents(parts.library.view())]).toEqual([current])
    await parts.server.advance(TRASH_RETENTION_MS)
    await purge({ ...parts, now: parts.server.time }, [])
    expect([...leavingContents(parts.library.view())]).toEqual([awaited, current])
  })

  test('a purge of nothing commits nothing', async () => {
    const parts = await setup()
    await purge(parts, ['missing'])
    expect(parts.library.pending()).toBe(false)
    expect(parts.writes.writes.filter(path => path.startsWith('v2/log/'))).toEqual([])
  })
})

describe('sweepTrash', () => {
  test('purges trash at exactly 30 days and not a millisecond before', async () => {
    const parts = await setup()
    await parts.library.commit([
      ...await parts.stored('c1', 'x'),
      ...parts.node('old', 'old.txt', null, 'c1'),
      { e: 'file', id: 'old', g: 'trash', v: 1_000 },
    ])
    await sweepTrash(parts, 1_000 + TRASH_RETENTION_MS - 1)
    expect(parts.library.view().nodes.has('old')).toBe(true)
    expect(leavingContents(parts.library.view()).size).toBe(0)
    await sweepTrash(parts, 1_000 + TRASH_RETENTION_MS)
    expect(parts.library.view().nodes.has('old')).toBe(false)
    expect([...leavingContents(parts.library.view())]).toEqual(['c1'])
  })
})
