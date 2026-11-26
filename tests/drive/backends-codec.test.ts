import { describe, expect, test } from 'vite-plus/test'

import {
  createDefaultBackendsConfig,
  decodeBackendsConfig,
  encodeBackendsConfig,
  isBackendsCodecError,
  normalizePrefix,
} from '../../src/drive/backends-codec'
import { FKN_BACKEND_ID, type BackendsConfig } from '../../src/drive/types'

describe('backends-codec', () => {
  test('round-trips default and populated S3, WebDAV, and Local Folder configurations', () => {
    const def = createDefaultBackendsConfig()
    expect(decodeBackendsConfig(encodeBackendsConfig(def))).toEqual(def)

    const populated: BackendsConfig = {
      v: 1,
      defaultBackendId: 's3-1',
      fknMirror: true,
      updatedAt: 5000,
      backends: [
        {
          id: 's3-1',
          kind: 's3',
          name: 'Cloudflare R2',
          endpoint: 'https://acc.r2.cloudflarestorage.com',
          bucket: 'drive-bucket',
          region: 'auto',
          accessKeyId: 'AKIA123',
          secretAccessKey: 'SECRET456',
          prefix: 'vault/main',
          forcePathStyle: true,
          encrypted: true,
          mirror: false,
          createdAt: 100,
          updatedAt: 200,
        },
        {
          id: 'dav-1',
          kind: 'webdav',
          name: 'Home NAS',
          baseUrl: 'https://nas.example.com/dav',
          authType: 'basic',
          username: 'alice',
          password: 'pw',
          prefix: 'Photos',
          encrypted: false,
          mirror: true,
          createdAt: 300,
          updatedAt: 400,
        },
        {
          id: 'loc-1',
          kind: 'local',
          name: 'Backup SSD',
          folderName: 'DriveBackup',
          encrypted: false,
          mirror: true,
          createdAt: 500,
          updatedAt: 600,
        },
      ],
    }

    expect(decodeBackendsConfig(encodeBackendsConfig(populated))).toEqual(populated)
  })

  test('normalizes prefixes and rejects traversal, bad URLs, duplicate IDs, and future versions', () => {
    expect(normalizePrefix('/foo//bar/')).toBe('foo/bar')
    expect(() => normalizePrefix('foo/../bar')).toThrow()

    const badReservedId = new TextEncoder().encode(JSON.stringify({
      v: 1,
      defaultBackendId: FKN_BACKEND_ID,
      fknMirror: false,
      backends: [{ id: FKN_BACKEND_ID, kind: 'local', name: 'Bad', encrypted: true, mirror: false, createdAt: 1, updatedAt: 1 }],
    }))
    expect(() => decodeBackendsConfig(badReservedId)).toThrow()

    const badEmbeddedCreds = new TextEncoder().encode(JSON.stringify({
      v: 1,
      defaultBackendId: FKN_BACKEND_ID,
      fknMirror: false,
      backends: [{
        id: 'd1',
        kind: 'webdav',
        name: 'Bad DAV',
        baseUrl: 'https://user:pass@dav.example.com',
        authType: 'none',
        encrypted: true,
        mirror: false,
        createdAt: 1,
        updatedAt: 1,
      }],
    }))
    expect(() => decodeBackendsConfig(badEmbeddedCreds)).toThrow()

    const future = new TextEncoder().encode(JSON.stringify({ v: 2, defaultBackendId: FKN_BACKEND_ID, fknMirror: false, backends: [] }))
    try {
      decodeBackendsConfig(future)
      expect.unreachable('should throw')
    } catch (err) {
      expect(isBackendsCodecError(err)).toBe(true)
      if (isBackendsCodecError(err)) expect(err.code).toBe('unsupported-version')
    }
  })
})
