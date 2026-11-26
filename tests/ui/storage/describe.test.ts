// A storage row says what the storage is and the one thing about it a person may need to act on, in a fixed order:
// a folder to choose here, access to allow, a failure, copies still being made, then up to date.
import type { StorageStatus } from '../../../src/app/storage'
import type { BackendEntry, StorageSettings } from '../../../src/domain/types'
import type { BackendProgress } from '../../../src/transfer/reconcile'

import { describe, expect, test } from 'vite-plus/test'

import { describeStorage, testLine } from '../../../src/ui/storage/describe'

const s3: BackendEntry = {
  id: 's3', kind: 's3', name: 'Bucket', endpoint: 'https://s3.example.com', region: 'us-east-1', bucket: 'box',
  accessKeyId: 'AKID', secretAccessKey: 'secret', prefix: '', pathStyle: false, encrypted: true, mirror: false,
}
const dav: BackendEntry = { id: 'dav', kind: 'webdav', name: 'Dav', url: 'https://dav.example.com/', auth: null, encrypted: false, mirror: true }
const disk: BackendEntry = { id: 'disk', kind: 'local', name: 'Disk', encrypted: true, mirror: false }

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
    [{ ok: false, reason: 'blocked' }, 'This storage does not allow requests from the browser (CORS).'],
    [{ ok: false, reason: 'read-only' }, 'This storage refuses writes.'],
  ] as const)('%o', ([result, line]) => {
    expect(testLine(result)).toBe(line)
  })
})
