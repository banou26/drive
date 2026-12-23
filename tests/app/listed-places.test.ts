// Where a listed file goes: a place that Drive still names, or one that somebody writes to while the file is on its way.
import type { Listed } from '../../src/app/listed'

import { expect, test } from 'vite-plus/test'

import { createExternalBackend } from '../../src/backends/external'
import { rawError } from '../../src/backends/raw'
import { FKN_BACKEND } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { purge } from '../../src/transfer/purge'
import { folder } from '../library/helpers'
import { dav, pathsOf, storageWorld, textAt } from '../transfer/storage-rig'
import { listedOn } from './listed-rig'

const MINUTE = 60_000

const setup = async (files: Record<string, string>) => {
  const w = storageWorld()
  const d = await w.device()
  const nas = await d.storage.add(dav('Nas', false))
  const store = w.storeOf(nas)
  for (const [path, text] of Object.entries(files)) await store.store.put(path, new Blob([text]))
  const rig = listedOn(w, d)
  await rig.crawl.refresh(nas)
  const at = (path: string): Listed => ({ backendId: nas, path, folder: false })
  return { w, d, nas, store, at, ...rig }
}

// The second try of a removal knows a copy by its name and size alone, and two copies of one photo have the same size.
test.for<[string, string, (rig: Awaited<ReturnType<typeof setup>>) => Promise<unknown>]>([
  ['renamed', 'photo.jpg', ({ listed, at }) => listed.rename([at('photo (1).jpg')], 'photo.jpg')],
  ['moved', 'photo.jpg', ({ listed, at }) => listed.move([at('old/photo.jpg')], { path: '' })],
  ['copied', 'photo (1) (copy).jpg', ({ listed, at }) => listed.copy(at('photo (1).jpg'))],
])('a listed file that is %s to the name of a copy whose removal is still tried is kept', async ([, name, change]) => {
  const rig = await setup({ 'photo (1).jpg': 'the photo', 'old/photo.jpg': 'the photo' })
  const { w, d, nas, store } = rig
  await d.addFile('f1', name, 'the photo', [nas])
  let tries = 0
  d.wraps.set(nas, backend => ({ ...backend, remove: async (...args) => {
    await backend.remove(...args)
    if (++tries === 1) throw platformError('unavailable', 'DELETE answered 504')
  } }))
  await purge(d.parts, ['f1'])
  await d.pass()
  expect([tries, pathsOf(store)]).toEqual([1, ['old/photo.jpg', 'photo (1).jpg']])

  await change(rig).catch(() => {})
  const before = pathsOf(store).length
  await w.server.advance(10 * MINUTE)
  await d.pass()
  await d.pass()
  expect(pathsOf(store)).toHaveLength(before)
})

// A server shows a file once it has all of it, and takes one that is there by then for an older version of it.
test.for<[string, (rig: Awaited<ReturnType<typeof setup>>) => Promise<unknown>]>([
  ['renamed', ({ listed, at }) => listed.rename([at('trip/film (1).mp4')], 'film.mp4')],
  ['moved', ({ listed, at }) => listed.move([at('film.mp4')], { path: 'trip' })],
])('a listed file that is %s to a name that Drive is writing to is kept', async ([, change]) => {
  const rig = await setup({ 'trip/film (1).mp4': 'their film', 'film.mp4': 'their film' })
  const { d, nas, store } = rig
  await d.library.commit(folder('f', 'trip'))
  await d.addFile('f1', 'film.mp4', 'the film of Drive', [FKN_BACKEND], 'f')
  await d.storage.setPrimary(nas)
  const writing = new Set<string>()
  d.wraps.set(nas, () => createExternalBackend(d.library.view().backends.get(nas)!, store.store, { writing }))
  const { put } = store.store
  store.store.put = async (path, data, options) => {
    if (options?.createOnly && store.objects.has(path)) throw rawError('exists', `${path} exists`)
    if (path === 'trip/film.mp4') await change(rig).catch(() => {})
    await put(path, data)
  }
  await d.pass()
  await d.pass()
  expect(pathsOf(store).map(path => textAt(store, path) ?? '').sort()).toEqual(['the film of Drive', 'their film', 'their film'])
})
