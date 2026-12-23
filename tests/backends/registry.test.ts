// A backend holds a session's state (the relay switch, the folders it made), so it is built once per config and the
// views that only move files around must not rebuild it. A folder handle lives beside the upload journal.
import type { BackendEntry, LibraryView } from '../../src/domain/types'

import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { createIdbLocalHandles, createMemoryLocalHandles } from '../../src/backends/local-handles'
import { createBackends, testBackend } from '../../src/backends/registry'
import { emptyView } from '../../src/domain/view'
import { createIdbJobStore } from '../../src/transfer/journal'
import { fakeIndexedDB } from '../transfer/idb'

const relay = { fetch: () => Promise.reject(new Error('unused')) }
const objects = {} as never

const DAV: BackendEntry = { id: 'd1', kind: 'webdav', name: 'Box', url: 'https://dav.example.test/f/', auth: null, encrypted: true, mirror: false }
const DISK: BackendEntry = { id: 'l1', kind: 'local', name: 'Disk', encrypted: false, mirror: false }

afterEach(() => {
  vi.unstubAllGlobals()
})

const viewWith = (...entries: BackendEntry[]): LibraryView =>
  ({ ...emptyView(), backends: new Map(entries.map(entry => [entry.id, entry])) })

describe('createBackends', () => {
  test('FKN always, one backend per entry, each built once and again only when its config changes', () => {
    const backends = createBackends({ objects, relay, handles: createMemoryLocalHandles() })
    expect([...backends.for(emptyView()).keys()]).toEqual(['fkn'])
    const first = backends.for(viewWith(DAV, DISK))
    expect([...first.keys()]).toEqual(['fkn', 'd1', 'l1'])
    const same = backends.for({ ...viewWith({ ...DAV }, { ...DISK }), rev: 9 })
    expect(same).toBe(first)
    const renamed = backends.for(viewWith({ ...DAV, name: 'Renamed' }, DISK))
    expect(renamed.get('d1')).not.toBe(first.get('d1'))
    expect(renamed.get('l1')).toBe(first.get('l1'))
    expect(renamed.get('fkn')).toBe(first.get('fkn'))
    expect([...backends.for(viewWith(DISK)).keys()]).toEqual(['fkn', 'l1'])
  })

  // The server shows neither file before it is written, and takes the second one of a name for a newer version.
  test('two files of one name are kept apart though the storage is renamed while the first is written', async () => {
    const files = new Map<string, string>()
    vi.stubGlobal('fetch', async (url: string, { method, body }: RequestInit) => {
      if (method !== 'PUT') return new Response(null, { status: 404 })
      files.set(decodeURIComponent(new URL(url).pathname.slice('/f/'.length)), await (body as Blob).text())
      return new Response(null, { status: 201 })
    })
    const backends = createBackends({ objects, relay, handles: createMemoryLocalHandles() })
    const stored = await Promise.all(['Box', 'Renamed'].map(name =>
      backends.for(viewWith({ ...DAV, name, encrypted: false })).get('d1')!.put(new Blob([name]), { place: { path: 'a.txt' } })))
    expect(stored.map(({ replica }) => files.get(replica.locator))).toEqual(['Box', 'Renamed'])
  })
})

describe('local folders', () => {
  test('a folder that is not chosen on this device reports none and the store refuses it', async () => {
    const handles = createMemoryLocalHandles()
    expect(await handles.permission('l1')).toBe('none')
    expect(await testBackend(DISK, { relay, handles })).toEqual({ ok: false, reason: 'denied' })
  })

  test('permission follows the handle', async () => {
    const handles = createMemoryLocalHandles()
    let state: PermissionState = 'prompt'
    const handle = {
      kind: 'directory',
      queryPermission: async () => state,
      requestPermission: async () => {
        state = 'granted'
        return state
      },
    } as unknown as FileSystemDirectoryHandle
    await handles.set('l1', handle)
    expect(await handles.permission('l1')).toBe('prompt')
    expect(await handles.request('l1')).toBe(true)
    expect(await handles.permission('l1')).toBe('granted')
    state = 'denied'
    expect(await handles.permission('l1')).toBe('none')
  })

  test('handles and unfinished uploads share the device database', async () => {
    const factory = fakeIndexedDB()
    const handles = createIdbLocalHandles('lib1', factory)
    await handles.set('l1', { kind: 'directory', name: 'Photos' } as unknown as FileSystemDirectoryHandle)
    const jobs = createIdbJobStore('lib1', factory)
    expect(await jobs.all()).toEqual([])
    const reopened = createIdbLocalHandles('lib1', factory)
    expect(await reopened.get('l1')).toEqual({ kind: 'directory', name: 'Photos' })
    await reopened.remove('l1')
    expect(await createIdbLocalHandles('lib1', factory).get('l1')).toBe(null)
  })
})
