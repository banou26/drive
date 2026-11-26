// A malformed op that slipped into a snapshot would be copied forward forever, so decoding accepts only exact shapes.
import type { Op, Segment, Snapshot } from '../../src/domain/ops'

import { describe, expect, test } from 'vite-plus/test'

import { decodeRoot, decodeSegment, decodeSnapshot, encodeRoot, encodeSegment, encodeSnapshot } from '../../src/library/codec'

const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
const S = '0000000000000010000writer01'

const VALID: Op[] = [
  { s: S, e: 'folder', id: 'd1', g: 'born', v: 1 },
  { s: S, e: 'file', id: 'f1', g: 'name', v: 'notes.txt' },
  { s: S, e: 'file', id: 'f1', g: 'parent', v: 'd1' },
  { s: S, e: 'folder', id: 'd1', g: 'parent', v: null },
  { s: S, e: 'file', id: 'f1', g: 'star', v: true },
  { s: S, e: 'file', id: 'f1', g: 'trash', v: null },
  { s: S, e: 'folder', id: 'd1', g: 'trash', v: 5 },
  { s: S, e: 'file', id: 'f1', g: 'body', v: { contentId: 'c1', modifiedAt: -3 } },
  { s: S, e: 'file', id: 'f1', g: 'share', v: 9 },
  { s: S, e: 'content', id: 'c1', g: 'blob', v: { size: 3, mime: 'text/plain', key: KEY } },
  { s: S, e: 'content', id: 'c2', g: 'blob', v: { size: 0, mime: '', key: KEY, sha256: 'f'.repeat(64) } },
  { s: S, e: 'content', id: 'c1', g: 'replica', k: 'fkn', v: { locator: 'u', encrypted: true, storedSize: 31 } },
  { s: S, e: 'content', id: 'c1', g: 'replica', k: 's3', v: { locator: 'u', encrypted: false, storedSize: 3, range: [0, 3] } },
  { s: S, e: 'content', id: 'c1', g: 'replica', k: 'dav', v: null },
  { s: S, e: 'content', id: 'c3', g: 'dead', v: true },
  { s: S, e: 'content', id: 'c1', g: 'replica', k: 'fkn', v: { locator: 'u', encrypted: true, storedSize: 31, key: KEY } },
  {
    s: S, e: 'backend', id: 'b1', g: 'config', v: {
      kind: 's3', name: 'Bucket', endpoint: 'https://s3.example.test:9000', region: 'eu-west-1', bucket: 'box',
      accessKeyId: 'AKID', secretAccessKey: 'secret', prefix: 'drive/files', pathStyle: false, encrypted: true, mirror: false,
    },
  },
  { s: S, e: 'backend', id: 'b2', g: 'config', v: { kind: 'webdav', name: 'Box', url: 'https://dav.example.test/f/', auth: { username: 'me', password: '' }, encrypted: false, mirror: true } },
  { s: S, e: 'backend', id: 'b3', g: 'config', v: { kind: 'webdav', name: 'Box', url: 'http://localhost:8080/', auth: { token: 't' }, encrypted: true, mirror: false } },
  { s: S, e: 'backend', id: 'b4', g: 'config', v: { kind: 'webdav', name: 'Box', url: 'https://dav.example.test/', auth: null, encrypted: true, mirror: false } },
  { s: S, e: 'backend', id: 'b5', g: 'config', v: { kind: 'local', name: 'Disk', encrypted: false, mirror: false } },
  { s: S, e: 'backend', id: 'b1', g: 'dead', v: true },
  { s: S, e: 'settings', id: 'library', g: 'storage', v: { primary: 'b1', fknMirror: true } },
]

const op = (fields: Record<string, unknown>) => fields as unknown as Op
const segmentOf = (ops: unknown[]) => encodeSegment({ v: 1, ops } as unknown as Segment)

describe('round trips', () => {
  test('root', () => {
    expect(decodeRoot(encodeRoot({ v: 1, libraryId: '4f1c2b58-7a43-4c4e-9b1e-0d2f8a6c3e11' })))
      .toEqual({ v: 1, libraryId: '4f1c2b58-7a43-4c4e-9b1e-0d2f8a6c3e11' })
  })

  test('segment and snapshot carry every kind of op', async () => {
    expect(await decodeSegment(await encodeSegment({ v: 1, ops: VALID }))).toEqual({ v: 1, ops: VALID })
    const snapshot: Snapshot = { v: 1, covers: { writer01: 1, writer02: 99_999_999 }, ops: VALID }
    expect(await decodeSnapshot(await encodeSnapshot(snapshot))).toEqual(snapshot)
  })

  test('a segment is gzip', async () => {
    const bytes = await encodeSegment({ v: 1, ops: VALID })
    expect([bytes[0], bytes[1]]).toEqual([0x1f, 0x8b])
  })
})

const base = VALID[1] as Record<string, unknown>
const replica = VALID[11] as Record<string, unknown>
const s3 = VALID[16] as Record<string, unknown>
const dav = VALID[17] as Record<string, unknown>
const settings = VALID[22] as Record<string, unknown>
const withConfig = (fields: Record<string, unknown>, from = s3) => op({ ...from, v: { ...(from.v as object), ...fields } })
const withoutConfig = (field: string) => {
  const { [field]: _, ...rest } = s3.v as Record<string, unknown>
  return op({ ...s3, v: rest })
}

const badOps: [string, Op][] = [
  ['a stamp with a letter in its ms', op({ ...base, s: 'x000000000000010000writer01' })],
  ['a stamp with an upper case counter', op({ ...base, s: '000000000000001000Awriter01' })],
  ['a stamp with a short writer', op({ ...base, s: '0000000000000010000w' })],
  ['an unknown entity', op({ ...base, e: 'drive' })],
  ['body on a folder', op({ ...base, e: 'folder', g: 'body', v: { contentId: 'c1', modifiedAt: 1 } })],
  ['name on a content', op({ ...base, e: 'content' })],
  ['an empty id', op({ ...base, id: '' })],
  ['an id with a slash', op({ ...base, id: 'a/b' })],
  ['an unknown register', op({ ...base, g: 'color' })],
  ['an extra field', op({ ...base, extra: 1 })],
  ['a missing value', op({ s: S, e: 'file', id: 'f1', g: 'name' })],
  ['k on a register without one', op({ ...base, k: 'fkn' })],
  ['a replica without k', op({ s: S, e: 'content', id: 'c1', g: 'replica', v: null })],
  ['a born that is not a whole number', op({ ...base, g: 'born', v: 1.5 })],
  ['a negative born', op({ ...base, g: 'born', v: -1 })],
  ['an empty name', op({ ...base, v: '' })],
  ['a name that is not text', op({ ...base, v: 3 })],
  ['a parent that is not an id', op({ ...base, g: 'parent', v: 'a/b' })],
  ['a star that is not boolean', op({ ...base, g: 'star', v: 1 })],
  ['a trash that is text', op({ ...base, g: 'trash', v: '5' })],
  ['a share that is negative', op({ ...base, g: 'share', v: -1 })],
  ['a body without modifiedAt', op({ ...base, g: 'body', v: { contentId: 'c1' } })],
  ['a body with an extra field', op({ ...base, g: 'body', v: { contentId: 'c1', modifiedAt: 1, x: 1 } })],
  ['a blob with a short key', op({ s: S, e: 'content', id: 'c1', g: 'blob', v: { size: 1, mime: 'a', key: 'abc' } })],
  ['a blob with a bad sha256', op({ s: S, e: 'content', id: 'c1', g: 'blob', v: { size: 1, mime: 'a', key: KEY, sha256: 'XYZ' } })],
  ['a blob with a negative size', op({ s: S, e: 'content', id: 'c1', g: 'blob', v: { size: -1, mime: 'a', key: KEY } })],
  ['a replica with an empty locator', op({ ...replica, v: { locator: '', encrypted: true, storedSize: 1 } })],
  ['a replica with a bad range', op({ ...replica, v: { locator: 'u', encrypted: true, storedSize: 1, range: [1] } })],
  ['a replica with a backendId field', op({ ...replica, v: { backendId: 'fkn', locator: 'u', encrypted: true, storedSize: 1 } })],
  ['a dead that is false', op({ s: S, e: 'file', id: 'f1', g: 'dead', v: false })],
  ['a replica with a short key', op({ ...replica, v: { locator: 'u', encrypted: true, storedSize: 1, key: 'abc' } })],
  ['a config on a file', op({ ...s3, e: 'file' })],
  ['a config with an unknown key', withConfig({ region2: 'x' })],
  ['a config without its prefix', withoutConfig('prefix')],
  ['a config of an unknown kind', withConfig({ kind: 'ftp' })],
  ['a config with an empty name', withConfig({ name: '' })],
  ['a config with a 101 character name', withConfig({ name: 'n'.repeat(101) })],
  ['an endpoint with a path', withConfig({ endpoint: 'https://s3.example.test/bucket' })],
  ['an endpoint with a trailing slash', withConfig({ endpoint: 'https://s3.example.test/' })],
  ['an endpoint that is not http', withConfig({ endpoint: 'ftp://s3.example.test' })],
  ['an endpoint that does not parse', withConfig({ endpoint: 'not a url' })],
  ['an endpoint with credentials', withConfig({ endpoint: 'https://a:b@s3.example.test' })],
  ['an empty bucket', withConfig({ bucket: '' })],
  ['a 256 character region', withConfig({ region: 'r'.repeat(256) })],
  ['an empty access key id', withConfig({ accessKeyId: '' })],
  ['a 256 character secret', withConfig({ secretAccessKey: 's'.repeat(256) })],
  ['a prefix with a leading slash', withConfig({ prefix: '/drive' })],
  ['a prefix with a trailing slash', withConfig({ prefix: 'drive/' })],
  ['a pathStyle that is not boolean', withConfig({ pathStyle: 'yes' })],
  ['an encrypted that is not boolean', withConfig({ encrypted: 1 })],
  ['a mirror missing', op({ ...s3, v: { ...(s3.v as object), mirror: undefined } })],
  ['a WebDAV url without a trailing slash', withConfig({ url: 'https://dav.example.test/f' }, dav)],
  ['a WebDAV url with a query', withConfig({ url: 'https://dav.example.test/f/?a=1' }, dav)],
  ['a WebDAV auth with both shapes', withConfig({ auth: { username: 'me', password: 'p', token: 't' } }, dav)],
  ['a WebDAV auth with an empty username', withConfig({ auth: { username: '', password: 'p' } }, dav)],
  ['a WebDAV auth with an empty token', withConfig({ auth: { token: '' } }, dav)],
  ['a WebDAV auth that is a string', withConfig({ auth: 'Basic abc' }, dav)],
  ['an S3 field on a WebDAV config', withConfig({ bucket: 'b' }, dav)],
  ['a local config with a url', op({ s: S, e: 'backend', id: 'b5', g: 'config', v: { kind: 'local', name: 'Disk', encrypted: false, mirror: false, url: 'https://x/' } })],
  ['settings under another id', op({ ...settings, id: 'other' })],
  ['settings with an unknown key', op({ ...settings, v: { primary: 'fkn', fknMirror: false, extra: 1 } })],
  ['settings with a primary that is not an id', op({ ...settings, v: { primary: 'a/b', fknMirror: false } })],
  ['storage on a backend', op({ ...settings, e: 'backend' })],
  ['a dead settings', op({ s: S, e: 'settings', id: 'library', g: 'dead', v: true })],
]

describe('decoding rejects', () => {
  test.for(badOps)('%s', async ([, bad]) => {
    expect(await decodeSegment(await segmentOf([VALID[0], bad]))).toBe('corrupt')
    expect(await decodeSnapshot(await encodeSnapshot({ v: 1, covers: {}, ops: [bad] }))).toBe('corrupt')
  })

  const text = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))

  test.for([
    ['a root without libraryId', { v: 1 }],
    ['a root with an extra field', { v: 1, libraryId: 'x', more: 1 }],
    ['a root with version 0', { v: 0, libraryId: 'x' }],
    ['a root with a fractional version', { v: 1.5, libraryId: 'x' }],
    ['a root that is an array', [1]],
  ] as const)('%s', ([, value]) => {
    expect(decodeRoot(text(value))).toBe('corrupt')
  })

  test.for([
    ['a snapshot without covers', { v: 1, ops: [] }],
    ['covers with a bad writer', { v: 1, covers: { 'a/b': 1 }, ops: [] }],
    ['covers with seq 0', { v: 1, covers: { writer01: 0 }, ops: [] }],
    ['covers with a fractional seq', { v: 1, covers: { writer01: 1.5 }, ops: [] }],
  ] as const)('%s', async ([, value]) => {
    expect(await decodeSnapshot(await encodeSnapshot(value as unknown as Snapshot))).toBe('corrupt')
  })

  test('bytes that are not JSON, not UTF-8 or not gzip', async () => {
    expect(decodeRoot(new TextEncoder().encode('{'))).toBe('corrupt')
    expect(decodeRoot(new Uint8Array([0xff, 0xfe]))).toBe('corrupt')
    expect(await decodeSegment(text({ v: 1, ops: [] }))).toBe('corrupt')
    expect(await decodeSnapshot(new Uint8Array([0x1f, 0x8b, 0, 0]))).toBe('corrupt')
  })

  test('a segment whose ops are not a list', async () => {
    expect(await decodeSegment(await encodeSegment({ v: 1, ops: {} } as unknown as Segment))).toBe('corrupt')
  })
})

describe('a newer version is unsupported', () => {
  test('in every format, whatever else it holds', async () => {
    const newer = new TextEncoder().encode(JSON.stringify({ v: 2, shape: 'unknown' }))
    expect(decodeRoot(newer)).toBe('unsupported')
    expect(await decodeSegment(await encodeSegment({ v: 2, shape: 'unknown' } as unknown as Segment))).toBe('unsupported')
    expect(await decodeSnapshot(await encodeSnapshot({ v: 2 } as unknown as Snapshot))).toBe('unsupported')
  })
})
