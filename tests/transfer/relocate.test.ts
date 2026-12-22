// A readable copy is the person's own file on their own storage, so it follows renames and moves, and a move that
// stops halfway must still leave the library pointing at a copy that exists.
import type { Draft } from '../../src/domain/ops'
import type { Platform } from '../../src/platform/port'

import { describe, expect, test } from 'vite-plus/test'

import { FKN_BACKEND } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { folder, gate } from '../library/helpers'
import { dav, pathsOf, replicaOn, storageWorld, textAt } from './storage-rig'

const FILE = 'f1aaaaaaaaaa'

const setup = async (files?: (files: Platform['files']) => Platform['files']) => {
  const w = storageWorld()
  const d = await w.device({ files })
  await d.library.commit([...folder('d1', 'Docs'), ...folder('e1', 'Else')])
  await d.addFile(FILE, 'a.txt', 'my notes', [FKN_BACKEND], 'd1')
  const mirror = await d.storage.add(dav('Disk', false, true))
  await d.pass()
  expect(pathsOf(w.storeOf(mirror))).toEqual(['Docs/a.txt'])
  const store = w.storeOf(mirror)
  const readable = async () => {
    d.wraps.set(FKN_BACKEND, backend => ({ ...backend, open: () => Promise.reject(platformError('unavailable', 'off')) }))
    const text = await d.read(d.library.view().nodes.get(FILE)!.name)
    d.wraps.delete(FKN_BACKEND)
    return text
  }
  return { w, d, mirror, store, readable }
}

describe('a readable copy follows its file', () => {
  test.for([
    ['a renamed file', [{ e: 'file', id: FILE, g: 'name', v: 'b.txt' }], 'Docs/b.txt'],
    ['a moved file', [{ e: 'file', id: FILE, g: 'parent', v: 'e1' }], 'Else/a.txt'],
    ['a renamed parent folder', [{ e: 'folder', id: 'd1', g: 'name', v: 'Papers' }], 'Papers/a.txt'],
  ] as Array<[string, Draft[], string]>)('%s ends at the new path and nothing is left at the old one', async ([, change, path]) => {
    const { d, mirror, store, readable } = await setup()
    await d.library.commit(change)
    expect(d.reconciler().view().backends.get(mirror)?.misplaced).toBe(1)
    await d.pass()
    expect(pathsOf(store)).toEqual([path])
    expect(replicaOn(d.library, `c-${FILE}`, mirror)?.locator).toBe(path)
    expect(d.reconciler().view().backends.get(mirror)?.misplaced).toBe(0)
    expect(await readable()).toBe('my notes')
  })

  test('one that another file has too stays where it was for that', async () => {
    const { d, mirror, store } = await setup()
    const { locator, encrypted, storedSize } = replicaOn(d.library, `c-${FILE}`, mirror)!
    // Two devices that take over one file from the listing before they hear of each other leave this.
    await d.addFile('f2', 'a.txt', 'my notes', [FKN_BACKEND], 'd1')
    await d.library.commit([{ e: 'content', id: 'c-f2', g: 'replica', k: mirror, v: { locator, encrypted, storedSize } }])
    await d.library.commit([{ e: 'file', id: FILE, g: 'name', v: 'b.txt' }])
    await d.pass()
    expect(pathsOf(store)).toEqual(['Docs/a.txt', 'Docs/b.txt'])
  })

  test('in a folder on this device, another file as large is not taken for the copy', async () => {
    const w = storageWorld()
    const d = await w.device()
    const box = await d.storage.add({ kind: 'local', name: 'Folder', encrypted: false, mirror: false })
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, box])
    await w.storeOf(box).store.put('a.txt', new Blob(['two']))
    await d.library.commit([{ e: 'file', id: 'f1', g: 'name', v: 'b.txt' }])
    await d.pass()
    expect(pathsOf(w.storeOf(box))).toEqual(['a.txt'])
    expect(replicaOn(d.library, 'c-f1', box)?.locator).toBe('a.txt')
  })

  test('in a folder on this device, a file saved under the old name meanwhile stays', async () => {
    const w = storageWorld()
    const d = await w.device()
    const box = await d.storage.add({ kind: 'local', name: 'Folder', encrypted: false, mirror: false })
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, box])
    d.wraps.set(box, backend => ({ ...backend, move: async (...args) => {
      const moved = await backend.move!(...args)
      await w.storeOf(box).store.put('a.txt', new Blob(['two']))
      return moved
    } }))
    await d.library.commit([{ e: 'file', id: 'f1', g: 'name', v: 'b.txt' }])
    await d.pass()
    expect(['a.txt', 'b.txt'].map(path => textAt(w.storeOf(box), path))).toEqual(['two', 'one'])
  })

  test('the old copy goes though the tab closes before it is removed', async () => {
    const { w, d, mirror, store } = await setup()
    let arrive = () => {}
    const removing = new Promise<void>(resolve => { arrive = resolve })
    d.wraps.set(mirror, backend => ({ ...backend, remove: () => {
      arrive()
      return new Promise<never>(() => {})
    } }))
    await d.library.commit([{ e: 'file', id: FILE, g: 'name', v: 'b.txt' }])
    void d.pass()
    await removing
    d.reconciler().close()
    d.library.close()
    expect(pathsOf(store)).toEqual(['Docs/a.txt', 'Docs/b.txt'])
    await (await w.device()).pass()
    expect(pathsOf(store)).toEqual(['Docs/b.txt'])
  })

  test('the new location is stored before the old copy is removed', async () => {
    let holding = false
    let writes: ReturnType<typeof gate> | null = null
    const { d, mirror, store } = await setup(files => {
      writes = gate(files, 'write', path => holding && path.startsWith('v2/log/'))
      return writes.files
    })
    await d.library.commit([{ e: 'file', id: FILE, g: 'name', v: 'b.txt' }])
    holding = true
    d.reconciler().kick()
    const passing = d.fire(2_000)
    await writes!.arrived
    expect(pathsOf(store)).toEqual(['Docs/a.txt', 'Docs/b.txt'])
    writes!.release()
    await passing
    expect(pathsOf(store)).toEqual(['Docs/b.txt'])
    expect(replicaOn(d.library, `c-${FILE}`, mirror)?.locator).toBe('Docs/b.txt')
  })

  test('a pass stopped after the move and before the commit, run again, ends at a copy that exists', async () => {
    const { d, mirror, store, readable } = await setup()
    await d.library.commit([{ e: 'file', id: FILE, g: 'name', v: 'b.txt' }])
    d.wraps.set(mirror, backend => ({
      ...backend,
      move: async (replica, place) => {
        await backend.move!(replica, place)
        throw platformError('unavailable', 'the tab closed')
      },
    }))
    await d.pass()
    expect(pathsOf(store)).toEqual(['Docs/a.txt', 'Docs/b.txt'])
    expect(replicaOn(d.library, `c-${FILE}`, mirror)?.locator).toBe('Docs/a.txt')
    d.wraps.delete(mirror)
    d.restart()
    await d.pass()
    const locator = replicaOn(d.library, `c-${FILE}`, mirror)?.locator
    expect(locator).toMatch(/^Docs\/b \([0-9a-f]{8}\)\.txt$/)
    expect(store.objects.has(locator!)).toBe(true)
    expect(store.objects.has('Docs/a.txt')).toBe(false)
    expect(await readable()).toBe('my notes')
  })
})
