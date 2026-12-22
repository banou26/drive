// A duplicate is linked to bytes already stored, so those bytes have to be somewhere every device can read.
import type { BackendEntry, Content, LibraryView } from '../../src/domain/types'
import type { UploadJob } from '../../src/transfer/job'

import { describe, expect, test } from 'vite-plus/test'

import { FKN_BACKEND, PACK_MIME } from '../../src/domain/types'
import { repeatOf } from '../../src/transfer/plan'
import { file, viewOf } from '../ui/view'

const HASH = 'a'.repeat(64)
const folderHere: BackendEntry = { id: 'disk', kind: 'local', name: 'Disk', encrypted: true, mirror: false }
const bucket: BackendEntry = {
  id: 's3', kind: 's3', name: 'Bucket', endpoint: 'https://s3.example.test', region: 'r', bucket: 'b',
  accessKeyId: 'a', secretAccessKey: 's', prefix: '', pathStyle: true, encrypted: true, mirror: false,
}

const job = { name: 'new.jpg', size: 7, parentId: null } as UploadJob

const viewWith = (content: Partial<Content>, on: string[]): LibraryView => {
  const view = viewOf([file('f1', 'old.jpg')])
  const stored: Content = {
    id: 'c-f1', size: 7, mime: 'image/jpeg', key: 'k', sha256: HASH,
    replicas: on.map(backendId => ({ backendId, locator: 'x', encrypted: true, storedSize: 7 })),
    ...content,
  }
  return { ...view, contents: new Map([[stored.id, stored]]), backends: new Map<string, BackendEntry>([[folderHere.id, folderHere], [bucket.id, bucket]]) }
}

describe('repeatOf', () => {
  test.for([
    ['a copy on FKN storage', [FKN_BACKEND], true],
    ['a copy on an S3 storage', ['s3'], true],
    ['a copy only in a folder on one device', ['disk'], false],
    ['a folder copy beside an FKN copy', ['disk', FKN_BACKEND], true],
    ['no copy at all', [], false],
  ] as const)('%s', ([, on, linked]) => {
    expect(repeatOf(viewWith({}, [...on]), job, HASH) !== null).toBe(linked)
  })

  // An upload makes its own file over such a content before it learns that the copies go, and stores the bytes itself then.
  test('the copies of a file deleted for good never match, though a file uses them', () => {
    const view = viewWith({ omitted: ['leaving'] }, ['s3', FKN_BACKEND])
    for (const nodes of [view.nodes, new Map()]) expect(repeatOf({ ...view, nodes }, job, HASH)).toBeNull()
  })

  test('other bytes, another size and a pack never match', () => {
    expect(repeatOf(viewWith({}, [FKN_BACKEND]), job, 'b'.repeat(64))).toBeNull()
    expect(repeatOf(viewWith({ size: 8 }, [FKN_BACKEND]), job, HASH)).toBeNull()
    expect(repeatOf(viewWith({ mime: PACK_MIME }, [FKN_BACKEND]), job, HASH)).toBeNull()
  })
})
