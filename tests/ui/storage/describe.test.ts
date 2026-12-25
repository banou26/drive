// A storage row says what the storage is and the one thing about it a person may need to act on, in a fixed order:
// a service this build lacks, a sign-in, a folder to choose here, access to allow, a failure, copies still being made,
// then up to date.
import type { FolderStatus } from '../../../src/app/folders'
import type { StorageStatus } from '../../../src/app/storage'
import type { BackendEntry, StorageSettings } from '../../../src/domain/types'
import type { BackendProgress } from '../../../src/transfer/reconcile'

import { describe, expect, test } from 'vite-plus/test'

import { amountsLine, describeFolder, describeStorage, signInLine, testLine } from '../../../src/ui/storage/describe'

const s3: BackendEntry = {
  id: 's3', kind: 's3', name: 'Bucket', endpoint: 'https://s3.example.com', region: 'us-east-1', bucket: 'box',
  accessKeyId: 'AKID', secretAccessKey: 'secret', prefix: '', pathStyle: false, encrypted: true, mirror: false,
}
const dav: BackendEntry = { id: 'dav', kind: 'webdav', name: 'Dav', url: 'https://dav.example.com/', auth: null, encrypted: false, mirror: true }
const disk: BackendEntry = { id: 'disk', kind: 'local', name: 'Disk', encrypted: true, mirror: false }
const files: BackendEntry = { id: 'files', kind: 'site', name: 'Files', provider: 'memory', jar: 'persistent', folder: 'Drive', encrypted: true, mirror: false }
const plainFiles: BackendEntry = { ...files, encrypted: false, mirror: true }
const filesFirst: StorageSettings = { primary: 'files', fknMirror: false }

const fknFirst: StorageSettings = { primary: 'fkn', fknMirror: false }
const progress = (present: number, wanted: number, change: Partial<BackendProgress> = {}): BackendProgress =>
  ({ wanted, present, misplaced: 0, error: null, ...change })

describe('describeStorage', () => {
  test.for([
    ['FKN as the default, complete', null, fknFirst, progress(3, 3), 'ready', 'FKN Storage', 'FKN · Default · Encrypted', 'Up to date', null],
    ['FKN as the default with nothing yet', null, fknFirst, progress(0, 0), 'ready', 'FKN Storage', 'FKN · Default · Encrypted', 'Up to date', null],
    ['FKN keeping a copy, behind', null, { primary: 's3', fknMirror: true }, progress(340, 352), 'ready', 'FKN Storage', 'FKN · Keeps a copy · Encrypted', '340 of 352 files', null],
    ['FKN, not a target', null, { primary: 's3', fknMirror: false }, undefined, 'ready', 'FKN Storage', 'FKN · Encrypted', null, null],
    ['S3 as the default', s3, { primary: 's3', fknMirror: false }, progress(1, 1), 'ready', 'Bucket', 'S3 · Default · Encrypted', 'Up to date', null],
    ['S3, not a target', s3, fknFirst, undefined, 'ready', 'Bucket', 'S3 · Encrypted', null, null],
    ['a readable WebDAV mirror with copies misplaced', dav, fknFirst, progress(5, 5, { misplaced: 2 }), 'ready', 'Dav', 'WebDAV · Keeps a copy · Not encrypted', '3 of 5 files', null],
    ['a mirror refused', dav, fknFirst, progress(1, 5, { error: 'denied' }), 'ready', 'Dav', 'WebDAV · Keeps a copy · Not encrypted', 'Access was refused.', null],
    ['a mirror that cannot be reached', dav, fknFirst, progress(1, 5, { error: 'unavailable' }), 'ready', 'Dav', 'WebDAV · Keeps a copy · Not encrypted', 'Cannot be reached.', null],
    ['an error of another kind reads as progress', dav, fknFirst, progress(1, 5, { error: 'not-found' }), 'ready', 'Dav', 'WebDAV · Keeps a copy · Not encrypted', '1 of 5 files', null],
    ['a folder with none chosen here, before its error', disk, { primary: 'disk', fknMirror: false }, progress(0, 2, { error: 'denied' }), 'needs-folder', 'Disk', 'Folder on this device · Default · Encrypted', 'No folder chosen on this device', 'Choose folder'],
    ['a folder waiting for access', disk, fknFirst, undefined, 'needs-permission', 'Disk', 'Folder on this device · Encrypted', null, 'Allow access'],
  ] as const)('%s', ([, entry, settings, reconcile, status, name, details, state, action]) => {
    expect(describeStorage(entry, settings, reconcile, status as StorageStatus)).toEqual({ name, details, state, action })
  })
})

describe('a site storage', () => {
  test.for([
    ['a service this build does not know, before its sign-in', files, filesFirst, progress(0, 2, { error: 'denied' }), 'no-service', undefined, 'Files', 'Another service · Default · Encrypted', 'This service is not available in this version.', null],
    ['never signed in on this device', files, fknFirst, undefined, 'needs-sign-in', 'Memory Files', 'Files', 'Memory Files · Encrypted', 'Not signed in on this device', 'Sign in'],
    ['never signed in, before its error', files, filesFirst, progress(0, 2, { error: 'denied' }), 'needs-sign-in', 'Memory Files', 'Files', 'Memory Files · Default · Encrypted', 'Not signed in on this device', 'Sign in'],
    ['signed out since it was signed in', plainFiles, fknFirst, progress(1, 2, { error: 'denied' }), 'signed-out', 'Memory Files', 'Files', 'Memory Files · Keeps a copy · Not encrypted', 'Signed out', 'Sign in again'],
    ['ready, failing', plainFiles, fknFirst, progress(1, 2, { error: 'unavailable' }), 'ready', 'Memory Files', 'Files', 'Memory Files · Keeps a copy · Not encrypted', 'Cannot be reached.', null],
    ['ready, behind', files, filesFirst, progress(1, 2), 'ready', 'Memory Files', 'Files', 'Memory Files · Default · Encrypted', '1 of 2 files', null],
    ['ready, complete', files, filesFirst, progress(2, 2), 'ready', 'Memory Files', 'Files', 'Memory Files · Default · Encrypted', 'Up to date', null],
    ['ready, not a target', files, fknFirst, undefined, 'ready', 'Memory Files', 'Files', 'Memory Files · Encrypted', null, null],
  ] as const)('%s', ([, entry, settings, reconcile, status, service, name, details, state, action]) => {
    expect(describeStorage(entry, settings, reconcile, status as StorageStatus, false, service)).toEqual({ name, details, state, action })
  })
})

describe('a pass still running', () => {
  test('a target with every copy counted reads Saving until the pass ends', () => {
    expect(describeStorage(s3, { primary: 's3', fknMirror: false }, progress(2, 2), 'ready', true).state).toBe('Saving')
    expect(describeStorage(s3, { primary: 's3', fknMirror: false }, progress(2, 2), 'ready', false).state).toBe('Up to date')
    expect(describeStorage(s3, { primary: 's3', fknMirror: false }, progress(1, 2), 'ready', true).state).toBe('1 of 2 files')
  })
})

describe('testLine', () => {
  test('a folder that fails its test is named as a folder', () => {
    expect(testLine({ ok: false, reason: 'denied' }, 'local')).toBe('This folder cannot be used.')
    expect(testLine({ ok: true }, 'local')).toBe('Connected.')
    expect(testLine({ ok: false, reason: 'denied' }, 's3')).toBe('The credentials were refused.')
  })


  test.for([
    [{ ok: true }, 'Connected.'],
    [{ ok: false, reason: 'unreachable' }, 'This storage cannot be reached.'],
    [{ ok: false, reason: 'denied' }, 'The credentials were refused.'],
    [{ ok: false, reason: 'blocked' }, 'This storage cannot be reached, or does not allow requests from the browser (CORS).'],
    [{ ok: false, reason: 'read-only' }, 'This storage refuses writes.'],
  ] as const)('%o', ([result, line]) => {
    expect(testLine(result)).toBe(line)
  })
})

test('a sign-in that did not go through says why in one line, and one that did says nothing', () => {
  expect((['authed', 'closed', 'blocked', 'not-ready', 'unsupported', 'failed'] as const).map(signInLine)).toEqual([
    null,
    'Sign-in did not finish.',
    'The sign-in window was blocked. Allow pop-ups and try again.',
    'Still loading. Try again.',
    'Sign-in is not available in this browser.',
    'Sign-in failed. Try again.',
  ])
})

describe('a folder that is kept like Drive', () => {
  test.for<[FolderStatus, number, number, string | null, string[]]>([
    ['same', 0, 0, 'Up to date', []],
    ['same', 0, 1, 'Up to date, except 1 item', ['Show']],
    ['same', 0, 312, 'Up to date, except 312 items', ['Show']],
    ['working', 0, 0, 'Syncing', []],
    ['working', 1, 0, '1 file left', []],
    ['working', 312, 1, '312 files left', ['Show']],
    ['full', 2, 2, 'Drive is full. 2 files left', ['Show']],
    ['disk-full', 1, 0, 'This disk is full. 1 file left', ['Try again']],
    ['disk-full', 1, 1, 'This disk is full. 1 file left', ['Try again', 'Show']],
    ['away', 0, 1, 'Drive cannot be reached.', []],
    ['denied', 0, 1, null, ['Allow access']],
    ['gone', 0, 1, 'This folder cannot be found.', ['Choose folder']],
    ['other', 0, 1, 'This is not the folder from before.', ['Choose folder', 'Use this one']],
  ])('that is %s with %i left and %i skipped', ([status, left, count, state, actions]) => {
    expect(describeFolder({ status, left, skipped: { count, first: [] } })).toEqual({ state, actions })
  })

  test('asks about what each side gets, and nothing when neither lacks any', () => {
    const none = { count: 0, size: 0 }
    const [here, there] = [{ count: 312, size: 4_100_000_000 }, { count: 1, size: 2_000 }]
    expect(amountsLine({ toDrive: here, toFolder: none })).toBe('Add 312 files (4.1 GB) from this folder to Drive?')
    expect(amountsLine({ toDrive: none, toFolder: there })).toBe('Add 1 file (2 KB) from Drive to this folder?')
    expect(amountsLine({ toDrive: here, toFolder: there })).toBe('Add 312 files (4.1 GB) from this folder to Drive, and 1 file (2 KB) from Drive to this folder?')
    expect(amountsLine({ toDrive: none, toFolder: none })).toBeNull()
  })
})
