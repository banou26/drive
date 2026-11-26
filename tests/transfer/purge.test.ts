// Removing bytes cannot be undone, so they go only after the deletion is stored, and only bytes nothing else uses.
import type { Draft } from '../../src/domain/ops'

import { describe, expect, test } from 'vite-plus/test'

import { createFknBackend } from '../../src/backends/fkn'
import { FKN_BACKEND, TRASH_RETENTION_MS } from '../../src/domain/types'
import { purge, sweepTrash } from '../../src/transfer/purge'
import { ACCOUNT, folder, gate, world } from '../library/helpers'
import { textOf } from './helpers'

const setup = async () => {
  const shared = world()
  const platform = shared.device()
  const writes = gate(platform.files, 'write', () => false)
  const library = shared.open(writes.files)
  await library.sync()
  const backends = new Map([[FKN_BACKEND, createFknBackend(platform.objects)]])
  const stored = async (contentId: string, text: string): Promise<Draft[]> => {
    const { replica: { backendId, ...replica }, key } = await backends.get(FKN_BACKEND)!.put(new Blob([text]))
    return [
      { e: 'content', id: contentId, g: 'blob', v: { size: text.length, mime: 'text/plain', key } },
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
  test('the deletion is stored before any byte is removed', async () => {
    const parts = await setup()
    await parts.library.commit([...folder('d', 'D'), ...await parts.stored('c1', 'one'), ...parts.node('f1', 'one.txt', 'd', 'c1')])
    const gated = gate(parts.platform.files, 'write', path => path.startsWith('v2/log/'))
    const library = parts.open(gated.files)
    await library.sync()
    expect(library.view().nodes.has('f1')).toBe(true)
    const purging = purge({ library, backends: parts.backends }, ['d'])
    await gated.arrived
    expect(parts.objects()).toHaveLength(1)
    expect(library.view().nodes.size).toBe(0)
    gated.release()
    await purging
    expect(parts.objects()).toEqual([])
    const other = await parts.look()
    expect(other.view().nodes.size).toBe(0)
    expect(other.view().contents.size).toBe(0)
  })

  test('a content another node still uses keeps its bytes', async () => {
    const parts = await setup()
    await parts.library.commit([
      ...folder('d', 'D'),
      ...await parts.stored('shared', 'both'),
      ...parts.node('inside', 'in.txt', 'd', 'shared'),
      ...parts.node('outside', 'out.txt', null, 'shared'),
    ])
    await purge(parts, ['d'])
    expect(parts.library.view().nodes.has('inside')).toBe(false)
    expect(parts.library.view().contents.has('shared')).toBe(true)
    expect(parts.objects()).toHaveLength(1)
    expect(await textOf(parts.library, parts.backends(), 'out.txt')).toBe('both')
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
    expect(parts.objects()).toHaveLength(1)
    await sweepTrash(parts, 1_000 + TRASH_RETENTION_MS)
    expect(parts.library.view().nodes.has('old')).toBe(false)
    expect(parts.objects()).toEqual([])
  })
})
