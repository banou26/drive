import { describe, expect, test } from 'vite-plus/test'

import { findOrphans, ORPHAN_MIN_AGE_MS } from '../../src/drive/recovery'
import { FKN_BACKEND_ID, type DriveIndex, type StoredObjectInfo } from '../../src/drive/types'

describe('orphan recovery', () => {
  test('flags only unreferenced ready objects older than 24 hours', () => {
    const now = 10_000_000_000
    const index: DriveIndex = {
      v: 1,
      entries: {
        f1: {
          id: 'f1',
          kind: 'file',
          parentId: null,
          name: 'kept.png',
          mime: 'image/png',
          size: 100,
          url: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000001',
          key: 'A'.repeat(43),
          thumb: {
            url: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000002',
            key: 'B'.repeat(43),
            offset: 0,
            length: 20,
            w: 64,
            h: 64,
          },
          createdAt: 100,
          updatedAt: 100,
        },
        extWithMirror: {
          id: 'extWithMirror',
          kind: 'file',
          parentId: null,
          name: 'ext.png',
          mime: 'image/png',
          size: 50,
          url: 'backend://s3-1/.fkn-drive/blobs/x.enc',
          key: 'C'.repeat(43),
          backendId: 's3-1',
          encrypted: true,
          replicas: [
            { backendId: 's3-1', locator: '.fkn-drive/blobs/x.enc', key: 'C'.repeat(43), encrypted: true, status: 'ready', updatedAt: 100 },
            { backendId: FKN_BACKEND_ID, locator: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000006', key: 'D'.repeat(43), encrypted: true, status: 'ready', updatedAt: 100 },
          ],
          createdAt: 100,
          updatedAt: 100,
        },
      },
      tombstones: {},
    }

    const listed: StoredObjectInfo[] = [
      { url: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000001', size: 128, status: 'ready', created: now - ORPHAN_MIN_AGE_MS - 10 },
      { url: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000002', size: 128, status: 'ready', created: now - ORPHAN_MIN_AGE_MS - 10 },
      { url: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000003', size: 128, status: 'ready', created: now - ORPHAN_MIN_AGE_MS + 1000 },
      { url: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000004', size: 128, status: 'uploading', created: now - ORPHAN_MIN_AGE_MS - 1000 },
      { url: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000005', size: 256, status: 'ready', created: now - ORPHAN_MIN_AGE_MS - 5000 },
      { url: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000006', size: 64, status: 'ready', created: now - ORPHAN_MIN_AGE_MS - 5000 },
    ]

    const orphans = findOrphans(listed, index, now)
    expect(orphans.map((o) => o.url)).toEqual([
      'https://cdn.fkn.app/00000000-0000-4000-8000-000000000005',
    ])
  })
})
