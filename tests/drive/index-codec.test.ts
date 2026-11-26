import { describe, expect, test } from 'vite-plus/test'

import {
  createEmptyIndex,
  decodeIndex,
  encodeIndex,
  getFileReplicas,
  getFknReplica,
  isFilePrimaryEncrypted,
  isIndexCodecError,
  isRetiredKeyError,
  mergeIndices,
  TOMBSTONE_MAX_AGE_MS,
} from '../../src/drive/index-codec'
import { FKN_BACKEND_ID, type DriveFileEntry, type DriveIndex } from '../../src/drive/types'

describe('index-codec', () => {
  test('round-trips empty and populated indices', () => {
    const empty = createEmptyIndex()
    expect(decodeIndex(encodeIndex(empty))).toEqual(empty)

    const populated: DriveIndex = {
      v: 1,
      entries: {
        f1: {
          id: 'f1',
          kind: 'folder',
          parentId: null,
          name: 'Work',
          starred: true,
          createdAt: 100,
          updatedAt: 200,
        },
        file1: {
          id: 'file1',
          kind: 'file',
          parentId: 'f1',
          name: 'notes.md',
          mime: 'text/markdown',
          size: 42,
          url: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000001',
          key: 'A'.repeat(43),
          shared: true,
          createdAt: 150,
          updatedAt: 250,
        },
      },
      tombstones: { gone: 500 },
    }

    expect(decodeIndex(encodeIndex(populated))).toEqual(populated)
  })

  test('rejects future schema versions (> 2) with unsupported-version while accepting v2', () => {
    const v2 = new TextEncoder().encode(JSON.stringify({ v: 2, entries: {} }))
    expect(decodeIndex(v2)).toEqual({ v: 2, entries: {}, tombstones: {} })

    const bytes = new TextEncoder().encode(JSON.stringify({ v: 3, entries: {} }))
    try {
      decodeIndex(bytes)
      expect.unreachable('should throw')
    } catch (error) {
      expect(isIndexCodecError(error)).toBe(true)
      if (isIndexCodecError(error)) expect(error.code).toBe('unsupported-version')
    }
  })

  test('rejects malformed payloads and mismatched entry keys', () => {
    const badJson = new TextEncoder().encode('{not-json')
    expect(() => decodeIndex(badJson)).toThrow()

    const badEntry = new TextEncoder().encode(JSON.stringify({
      v: 1,
      entries: {
        a: { id: 'b', kind: 'folder', parentId: null, name: 'x', createdAt: 1, updatedAt: 1 },
      },
    }))
    expect(() => decodeIndex(badEntry)).toThrow()
  })

  test('mergeIndices preserves independent files, newer updates, and tombstones', () => {
    const now = 10_000_000_000
    const remote: DriveIndex = {
      v: 1,
      entries: {
        a: {
          id: 'a',
          kind: 'folder',
          parentId: null,
          name: 'Remote New Name',
          createdAt: 100,
          updatedAt: now - 1_000,
        },
        b: {
          id: 'b',
          kind: 'folder',
          parentId: null,
          name: 'Only Remote',
          createdAt: 100,
          updatedAt: now - 5_000,
        },
        c: {
          id: 'c',
          kind: 'folder',
          parentId: null,
          name: 'Deleted Locally',
          createdAt: 100,
          updatedAt: now - 10_000,
        },
      },
      tombstones: {
        stale: now - TOMBSTONE_MAX_AGE_MS - 1,
      },
    }

    const local: DriveIndex = {
      v: 1,
      entries: {
        a: {
          id: 'a',
          kind: 'folder',
          parentId: null,
          name: 'Older Local Name',
          createdAt: 100,
          updatedAt: now - 4_000,
        },
        d: {
          id: 'd',
          kind: 'folder',
          parentId: null,
          name: 'Only Local',
          createdAt: 200,
          updatedAt: now - 2_000,
        },
      },
      tombstones: {
        c: now - 3_000,
      },
    }

    const merged = mergeIndices(remote, local, now)
    expect(Object.keys(merged.entries).sort()).toEqual(['a', 'b', 'd'])
    expect(merged.entries.a?.name).toBe('Remote New Name')
    expect(merged.tombstones).toEqual({ c: now - 3_000 })
  })

  test('detects retired key errors from FKN error strings', () => {
    expect(isRetiredKeyError(new Error('fkn:e2e-stale-epoch: this file is encrypted under a previous key you reset'))).toBe(true)
    expect(isRetiredKeyError(new Error('fkn:e2e-retired-format: stored data is in a format this version no longer opens'))).toBe(true)
    expect(isRetiredKeyError(new Error('fkn:e2e-locked'))).toBe(false)
  })

  test('round-trips multi-backend replicas and synthesizes legacy FKN replicas cleanly', () => {
    const legacyEntry: DriveFileEntry = {
      id: 'legacy',
      kind: 'file',
      parentId: null,
      name: 'old.bin',
      mime: 'application/octet-stream',
      size: 10,
      url: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000001',
      key: 'A'.repeat(43),
      createdAt: 10,
      updatedAt: 20,
    }
    expect(getFileReplicas(legacyEntry)).toEqual([
      {
        backendId: FKN_BACKEND_ID,
        locator: legacyEntry.url,
        key: legacyEntry.key,
        encrypted: true,
        storedSize: 10,
        status: 'ready',
        updatedAt: 20,
      },
    ])
    expect(getFknReplica(legacyEntry)?.locator).toBe(legacyEntry.url)
    expect(isFilePrimaryEncrypted(legacyEntry)).toBe(true)

    const multiIndex: DriveIndex = {
      v: 2,
      entries: {
        ext: {
          id: 'ext',
          kind: 'file',
          parentId: null,
          name: 'vacation.jpg',
          mime: 'image/jpeg',
          size: 512,
          url: 'backend://dav-1/Trips/vacation.jpg',
          key: '',
          backendId: 'dav-1',
          encrypted: false,
          replicas: [
            {
              backendId: 'dav-1',
              locator: 'Trips/vacation.jpg',
              encrypted: false,
              storedSize: 512,
              status: 'ready',
              updatedAt: 100,
            },
            {
              backendId: FKN_BACKEND_ID,
              locator: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000009',
              key: 'K'.repeat(43),
              encrypted: true,
              storedSize: 512,
              status: 'ready',
              updatedAt: 105,
            },
          ],
          createdAt: 100,
          updatedAt: 105,
        },
      },
      tombstones: {},
    }
    const encodedMulti = encodeIndex({ ...multiIndex, v: 1 })
    const rawDecoded = JSON.parse(new TextDecoder().decode(encodedMulti)) as { v: number }
    expect(rawDecoded.v).toBe(2)
    const decoded = decodeIndex(encodedMulti)
    expect(decoded).toEqual(multiIndex)
    const decodedEntry = decoded.entries.ext as DriveFileEntry
    expect(isFilePrimaryEncrypted(decodedEntry)).toBe(false)
    expect(getFknReplica(decodedEntry)?.locator).toBe('https://cdn.fkn.app/00000000-0000-4000-8000-000000000009')

    const merged = mergeIndices(createEmptyIndex(), { ...multiIndex, v: 1 }, 200)
    expect(merged.v).toBe(2)
    const plainMerged = mergeIndices(createEmptyIndex(), createEmptyIndex(), 200)
    expect(plainMerged.v).toBe(1)

    const badReplica = new TextEncoder().encode(JSON.stringify({
      v: 1,
      entries: {
        bad: {
          ...multiIndex.entries.ext,
          id: 'bad',
          replicas: [{ backendId: '', locator: 'x', encrypted: false, status: 'ready', updatedAt: 1 }],
        },
      },
    }))
    expect(() => decodeIndex(badReplica)).toThrow()
  })
})
