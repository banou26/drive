// Albums only name files: every command is one commit, and a file that is gone or trashed drops out on reading, never from the log.
import { describe, expect, test } from 'vite-plus/test'

import { createAlbums } from '../../src/app/albums'
import { albumCover, albumItems } from '../../src/domain/photos'
import { file, folder, world } from '../library/helpers'

const setup = async () => {
  const shared = world()
  const library = shared.open(shared.device().files)
  await library.sync()
  let ids = 0
  let at = 100
  const albums = createAlbums(library, { now: () => at++, newId: () => `album${++ids}` })
  await library.commit([...file('f1'), ...file('f2'), ...file('f3'), ...folder('d1')])
  return { shared, library, albums, album: (id: string) => library.view().albums.get(id) }
}

describe('albums', () => {
  test('create, rename and remove, each one commit that another device sees', async () => {
    const { shared, library, albums, album } = await setup()
    const id = await albums.create('  Summer  ')
    expect(album(id)).toEqual({ id, name: 'Summer', createdAt: 100, cover: null, items: new Map() })
    await albums.rename(id, 'Summer 2024')
    expect(album(id)).toMatchObject({ name: 'Summer 2024', createdAt: 100 })
    const other = await shared.look()
    expect(other.view().albums.get(id)?.name).toBe('Summer 2024')
    await albums.remove(id)
    expect(album(id)).toBeUndefined()
    expect(library.view().nodes.size).toBe(4)
  })

  test('a new album includes the selection before storage answers and on the next device', async () => {
    const { shared, library, albums } = await setup()
    const pending = albums.create('Trip', ['f1', 'd1', 'f2', 'f1', 'gone'])
    const immediate = library.view()
    const id = await pending
    const items = new Map([['f1', 100], ['f2', 100]])
    expect(immediate.albums.get(id)?.items).toEqual(items)
    expect((await shared.look()).view().albums.get(id)?.items).toEqual(items)
  })

  test('names go through the node name rule', async () => {
    const { albums, album } = await setup()
    await expect(albums.create('')).rejects.toThrow('name')
    await expect(albums.create('a/b')).rejects.toThrow('name')
    await expect(albums.create('n'.repeat(256))).rejects.toThrow('name')
    const id = await albums.create('Ok')
    await expect(albums.rename(id, '\u0007')).rejects.toThrow('name')
    expect(album(id)?.name).toBe('Ok')
  })

  test('a gone album refuses every command', async () => {
    const { albums } = await setup()
    await expect(albums.rename('gone', 'A')).rejects.toThrow('gone')
    await expect(albums.add('gone', ['f1'])).rejects.toThrow('gone')
    await expect(albums.take('gone', ['f1'])).rejects.toThrow('gone')
    await expect(albums.setCover('gone', 'f1')).rejects.toThrow('gone')
    await expect(albums.remove('gone')).rejects.toThrow('gone')
  })

  test('add puts each file not already in it, at the time of adding; take removes them', async () => {
    const { albums, album } = await setup()
    const id = await albums.create('Trip')
    await albums.add(id, ['f1', 'f2', 'f1', 'd1', 'missing'])
    expect(album(id)?.items).toEqual(new Map([['f1', 101], ['f2', 101]]))
    await albums.add(id, ['f2', 'f3'])
    expect(album(id)?.items).toEqual(new Map([['f1', 101], ['f2', 101], ['f3', 102]]))
    await albums.take(id, ['f1', 'f3', 'never'])
    expect(album(id)?.items).toEqual(new Map([['f2', 101]]))
  })

  test('items of trashed or deleted files are skipped on reading, and the cover falls back', async () => {
    const { library, albums, album } = await setup()
    const id = await albums.create('Trip')
    await albums.add(id, ['f1', 'f2', 'f3'])
    await albums.setCover(id, 'f3')
    expect(albumCover(library.view(), album(id)!)?.id).toBe('f3')
    await library.commit([{ e: 'file', id: 'f3', g: 'trash', v: 1 }, { e: 'file', id: 'f1', g: 'dead', v: true }])
    expect(albumItems(library.view(), id).map(node => node.id)).toEqual(['f2'])
    expect(album(id)?.items.size).toBe(3)
    expect(albumCover(library.view(), album(id)!)?.id).toBe('f2')
    await albums.setCover(id, null)
    expect(album(id)?.cover).toBe(null)
    await library.commit([{ e: 'file', id: 'f3', g: 'trash', v: null }])
    expect(albumItems(library.view(), id).map(node => node.id)).toEqual(['f2', 'f3'])
  })
})
