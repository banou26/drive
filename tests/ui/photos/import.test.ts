// Import hands a selection to the uploads. What is in Photos already must never be downloaded again, an album must get
// every photo picked in it wherever that one is, and nothing may be handed over that the default storage cannot take.
import type { GooglePhoto } from '../../../src/app/google-photos'
import type { Session } from '../../../src/app/session'
import type { Draft } from '../../../src/domain/ops'
import type { SiteConfig } from '../../../src/domain/types'
import type { SeedPhoto } from '../../fake/google-photos-service'

import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { createApp } from '../../../src/app/app'
import { createSeen } from '../../../src/backends/site/session'
import { albumItems, timeline } from '../../../src/domain/photos'
import { FKN_BACKEND } from '../../../src/domain/types'
import { createMemoryJobStore } from '../../../src/transfer/journal'
import { importPhotos, sortOut, unready } from '../../../src/ui/photos/import/import'
import { mount } from '../../backends/site/rig'
import { createFakeFrames } from '../../fake/frames'
import { createGooglePhotos } from '../../fake/google-photos-service'
import { ACCOUNTS, createGoogleService } from '../../fake/google-service'
import { createFakePlatform } from '../../fake/platform'
import { createFakeServer } from '../../fake/server'
import { png } from '../../media/bytes'
import { fakeMedia } from '../../media/fake'

const NOON = Date.UTC(2025, 5, 2, 12)

const closers: Array<() => void> = []

afterEach(() => {
  for (const close of closers.splice(0)) close()
  vi.unstubAllGlobals()
})

/** A session over an account and a fake Google Photos, both on one Google sign-in, which is made unless `signedIn` is false. */
const setup = async (signedIn = true) => {
  const server = createFakeServer()
  const google = createGoogleService()
  const photos = createGooglePhotos(google, { pageSize: 100 })
  const fake = createFakeFrames({ network: photos.handle, signedIn: () => fake.cookies('photos.google.com').SID !== undefined })
  const signIn = () => fake.visit(`${ACCOUNTS}/signin`, { method: 'POST' })
  if (signedIn) await signIn()
  const seen = createSeen(true)
  const storageSeen = createSeen(signedIn)
  const app = createApp({ ...createFakePlatform(server, { account: 'alice' }), frames: fake.frames }, {
    now: server.time,
    origin: 'https://drive.example',
    tabId: 'tab',
    presence: { hold: () => {}, alive: async () => false },
    jobs: () => createMemoryJobStore(),
    media: fakeMedia(),
    mount,
    seen: id => (id === 'google-photos' ? seen : storageSeen),
    collectDelay: 1_000_000,
    save: async () => {},
  })
  closers.push(() => {
    app.close()
    fake.closeAll()
  })
  await expect.poll(() => app.state().session?.library.status()).toBe('ready')
  const session = app.state().session as Session

  let made = 0
  const add = (name: string, extra: Partial<SeedPhoto> = {}) => {
    made++
    return photos.add({ name, bytes: png(40 + made, 30), takenAt: NOON - made * 60_000, ...extra })
  }
  const listed = async () => (await session.googlePhotos()!.page(null)).photos
  /** What is in Photos, newest first. */
  const inPhotos = () => timeline(session.library.view()).map(item => item.node.name)
  const downloads = () => photos.state.calls.filter(call => call === 'pLFTfd').length
  const phases = () => session.uploads.view().jobs.map(job => job.phase)
  /** Waits until every job has ended as `ends` says, in the order they were added. */
  const ended = (...ends: string[]) => expect.poll(phases, { timeout: 4_000 }).toEqual(ends)
  const album = (name: string) => [...session.library.view().albums.values()].filter(each => each.name === name)
  const drive = async (entry: Partial<SiteConfig> = {}) => {
    const id = await session.storage.add({ kind: 'site', name: 'Google', provider: 'google-drive', jar: 'persistent', folder: 'FKN Drive', encrypted: true, mirror: false, ...entry })
    await session.storage.setPrimary(id)
    return id
  }
  return { google, photos, signIn, session, add, listed, inPhotos, downloads, ended, album, drive }
}

const named = (photos: readonly GooglePhoto[], ...names: string[]) => names.map(name => photos.find(photo => photo.name === name) as GooglePhoto)

describe('from the library', () => {
  test('only what is neither in Photos nor on its way is fetched, and it lands in Photos with its star and its zone', async () => {
    const w = await setup()
    w.add('a.png', { favorite: true, zone: 540 })
    w.add('b.png')
    w.add('c.png')
    const photos = await w.listed()
    await importPhotos(w.session, named(photos, 'a.png'))
    await w.ended('done')
    w.photos.state.stalled.add(named(photos, 'b.png')[0]!.key)
    await importPhotos(w.session, named(photos, 'b.png'))
    await importPhotos(w.session, photos)
    await w.ended('done', 'uploading', 'done')
    const { jobs } = w.session.uploads.view()
    expect(jobs.map(job => job.name)).toEqual(['a.png', 'b.png', 'c.png'])
    expect(w.inPhotos()).toEqual(['a.png', 'c.png'])
    expect(timeline(w.session.library.view()).map(item => [item.node.starred, item.media.takenAt, item.media.zone])).toEqual([[true, NOON - 60_000, 540], [false, NOON - 180_000, 0]])
    expect(sortOut(w.session.library.view(), photos, w.session.uploads.importing())).toMatchObject({
      present: [expect.any(String), expect.any(String)], underway: [{ name: 'b.png' }], missing: [],
    })
  })

  test('one whose import failed is not on its way, and picked again it is imported', async () => {
    const w = await setup()
    const key = w.add('a.png', { withheld: true })
    const photos = await w.listed()
    await importPhotos(w.session, photos)
    await w.ended('failed')
    expect(w.session.uploads.importing()).toEqual(new Set())
    await importPhotos(w.session, photos)
    expect(w.session.uploads.importing()).toEqual(new Set([key]))
  })
})

describe('from an album', () => {
  test('every photo joins the Drive album of its name, and what is in Photos already does so at once with no download', async () => {
    const w = await setup()
    for (const name of ['a.png', 'b.png', 'c.png', 'd.png']) w.add(name)
    const photos = await w.listed()
    await importPhotos(w.session, named(photos, 'a.png', 'b.png'))
    await w.ended('done', 'done')
    expect(w.downloads()).toBe(2)

    const commits: Draft[][] = []
    const { commit } = w.session.library
    w.session.library.commit = drafts => {
      commits.push([...drafts])
      return commit(drafts)
    }
    await importPhotos(w.session, photos, 'Summer')
    const [album] = w.album('Summer')
    const joined = commits.map(drafts => drafts.filter(draft => draft.g === 'item').length).filter(count => count > 0)
    expect(joined[0]).toBe(2)
    await w.ended('done', 'done', 'done', 'done')
    expect(w.downloads()).toBe(4)
    expect(albumItems(w.session.library.view(), album!.id).map(node => node.name).sort()).toEqual(['a.png', 'b.png', 'c.png', 'd.png'])
    expect(w.album('Summer')).toHaveLength(1)
  })

  test('those on their way from the library join it as they arrive, listed once, and stay in it after Cancel all', async () => {
    const w = await setup()
    for (const name of ['a.png', 'b.png', 'c.png', 'd.png', 'e.png']) w.add(name)
    const photos = await w.listed()
    for (const { key } of named(photos, 'c.png', 'd.png', 'e.png')) w.photos.state.stalled.add(key)
    await w.session.albums.create('Summer')
    await importPhotos(w.session, photos)
    for (let count = 0; count < 2; count++) await importPhotos(w.session, named(photos, 'a.png', 'b.png', 'c.png'), 'Summer')
    await w.ended('done', 'done', 'uploading', 'uploading', 'uploading')
    w.session.uploads.cancelAll()
    const [album] = w.album('Summer')
    expect([albumItems(w.session.library.view(), album!.id).map(node => node.name).sort(), w.downloads()]).toEqual([['a.png', 'b.png'], 5])
  })

  test('one on its way into another album joins both', async () => {
    const w = await setup()
    w.add('a.png')
    const photos = await w.listed()
    for (const name of ['Summer', 'Winter']) await w.session.albums.create(name)
    for (const name of ['Summer', 'Winter']) await importPhotos(w.session, photos, name)
    await w.ended('done', 'done')
    const items = ['Summer', 'Winter'].map(name => albumItems(w.session.library.view(), w.album(name)[0]!.id).map(node => node.name))
    expect([items, w.downloads()]).toEqual([[['a.png'], ['a.png']], 1])
  })

  test('the oldest Drive album of that name is taken, and nothing is queued before a new one is stored', async () => {
    const w = await setup()
    w.add('a.png')
    const photos = await w.listed()
    await w.session.library.commit([
      { e: 'album', id: 'newer', g: 'info', v: { name: 'Summer', createdAt: 9 } },
      { e: 'album', id: 'older', g: 'info', v: { name: 'Summer', createdAt: 5 } },
    ])
    await importPhotos(w.session, photos, 'Summer')
    expect(w.session.uploads.view().jobs.map(job => job.album)).toEqual(['older'])

    const { albums } = w.session
    let queued: number | null = null
    const create = albums.create
    albums.create = async name => {
      const id = await create(name)
      queued = w.session.uploads.view().jobs.length
      return id
    }
    await importPhotos(w.session, photos, 'Winter')
    expect([queued, w.album('Winter')]).toEqual([1, [expect.objectContaining({ name: 'Winter' })]])
  })
})

describe('the default storage', () => {
  test('FKN storage, a storage that answers and a folder this device may use are ready', async () => {
    const w = await setup()
    expect(await unready(w.session)).toBeNull()
    await w.drive()
    expect(await unready(w.session)).toBeNull()
    expect(w.google.files()).toEqual([])
    await w.session.storage.setPrimary(FKN_BACKEND)
    expect(await unready(w.session)).toBeNull()
  })

  test('a service signed out since is asked for real, though its status says ready, and says so as the Storage screen does', async () => {
    const w = await setup()
    const id = await w.drive()
    w.google.signOut()
    expect(await w.session.storage.status(id)).toBe('ready')
    expect(await unready(w.session)).toEqual({ id, name: 'Google', state: 'Signed out', action: 'Sign in again' })
    expect(await w.session.storage.status(id)).toBe('signed-out')
  })

  test('a service never signed in to here, one that does not answer, a folder not chosen here and one that is gone are not ready', async () => {
    const w = await setup(false)
    const id = await w.drive()
    expect(await unready(w.session)).toEqual({ id, name: 'Google', state: 'Not signed in on this device', action: 'Sign in' })
    await w.signIn()
    expect(await w.session.storage.signIn(id)).toBe('authed')
    expect(await unready(w.session)).toBeNull()
    w.google.state.page = 503
    w.google.state.before = request => {
      if (request.url.includes('/drive/v2internal/files')) throw new TypeError('Failed to fetch')
    }
    expect(await unready(w.session)).toMatchObject({ name: 'Google', state: 'Cannot be reached.', action: null })
    const folder = await w.session.storage.add({ kind: 'local', name: 'Shelf', encrypted: false, mirror: false })
    await w.session.storage.setPrimary(folder)
    expect(await unready(w.session)).toEqual({ id: folder, name: 'Shelf', state: 'No folder chosen on this device', action: 'Choose folder' })
    const gone = { getFileHandle: () => Promise.reject(new DOMException('gone', 'NotFoundError')) } as unknown as FileSystemDirectoryHandle
    await w.session.storage.linkFolder(folder, gone)
    expect(await unready(w.session)).toMatchObject({ name: 'Shelf', state: 'Cannot be reached.', action: null })
  })

  test('S3 storage that cannot be reached or refuses a file is not ready, and one whose key may not remove files is', async () => {
    const w = await setup()
    const kept = new Map<string, BodyInit | null>()
    let refused = /^$/
    let down = false
    vi.stubGlobal('fetch', async (url: string, { method = 'GET', body = null }: RequestInit = {}) => {
      if (down) throw new TypeError('Failed to fetch')
      if (refused.test(method)) return new Response(null, { status: 403 })
      if (method === 'PUT') kept.set(url, body)
      if (url.includes('list-type')) return new Response('<ListBucketResult/>')
      return kept.has(url) ? new Response(method === 'GET' ? kept.get(url) : null, { status: 206 }) : new Response(null, { status: 404 })
    })
    const id = await w.session.storage.add({
      kind: 's3', name: 'Bucket', endpoint: 'https://s3.example', region: 'us-east-1', bucket: 'box', accessKeyId: 'AKID',
      secretAccessKey: 'secret', prefix: '', pathStyle: true, encrypted: true, mirror: false,
    })
    await w.session.storage.setPrimary(id)
    expect(await unready(w.session)).toBeNull()
    refused = /DELETE/
    expect(await unready(w.session)).toBeNull()
    for (refused of [/PUT/, /./]) expect(await unready(w.session)).toEqual({ id, name: 'Bucket', state: 'Access was refused.', action: null })
    down = true
    expect(await unready(w.session)).toEqual({ id, name: 'Bucket', state: 'Cannot be reached.', action: null })
  })
})
