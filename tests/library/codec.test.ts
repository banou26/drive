// A malformed op that slipped into a snapshot would be copied forward forever, so decoding accepts only exact shapes.
import type { Op, Segment, Snapshot } from '../../src/domain/ops'

import { describe, expect, test } from 'vite-plus/test'

import { decodeRoot, decodeSegment, decodeSnapshot, encodeRoot, encodeSegment, encodeSnapshot } from '../../src/library/codec'

const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
const S = '0000000000000010000writer01'
const LOCATOR = 'https://cdn.fkn.app/123e4567-e89b-42d3-a456-426614174000'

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
  {
    s: S, e: 'content', id: 'c1', g: 'media', v: {
      kind: 'image', takenAt: 1_700_000_000_000, zone: -840, width: 4_000, height: 3_000, durationMs: 0,
      camera: 'c'.repeat(100), place: [-90, 180],
    },
  },
  { s: S, e: 'content', id: 'c1', g: 'media', v: { kind: 'video', takenAt: 0, width: 0, height: 0, zone: 840 } },
  { s: S, e: 'content', id: 'c1', g: 'thumbs', v: { grid: { pack: 'p1', offset: 0, length: 9 }, tint: '#0a0b0c' } },
  {
    s: S, e: 'content', id: 'c1', g: 'thumbs', v: {
      grid: { pack: 'p1', offset: 9, length: 9 }, tint: '#ffffff',
      seek: { every: 1_000, frames: Array.from({ length: 500 }, (_, index) => ({ pack: 'p2', offset: index, length: 1 })) },
    },
  },
  { s: S, e: 'content', id: 'c1', g: 'thumbs', v: null },
  { s: S, e: 'album', id: 'a1', g: 'info', v: { name: 'Trip to the sea', createdAt: 5 } },
  { s: S, e: 'album', id: 'a1', g: 'cover', v: 'f1' },
  { s: S, e: 'album', id: 'a1', g: 'cover', v: null },
  { s: S, e: 'album', id: 'a1', g: 'item', k: 'f1', v: 7 },
  { s: S, e: 'album', id: 'a1', g: 'item', k: 'f2', v: null },
  { s: S, e: 'album', id: 'a2', g: 'dead', v: true },
  { s: S, e: 'content', id: 'c1', g: 'media', v: { kind: 'image', takenAt: -3_600_000, width: 1, height: 1 } },
  {
    s: S, e: 'share', id: 's1', g: 'info', v: {
      kind: 'folder', target: 'd1', name: 'Trip', madeAt: 5, count: 1, manifest: { locator: LOCATOR, key: KEY },
      pack: { locator: LOCATOR, key: KEY }, exposed: [['c1', LOCATOR]],
    },
  },
  { s: S, e: 'share', id: 's2', g: 'info', v: { kind: 'album', target: 'a1', name: 'A', madeAt: 0, count: 0, manifest: { locator: LOCATOR, key: KEY }, pack: null, exposed: [] } },
  { s: S, e: 'share', id: 's1', g: 'ending', v: true },
  { s: S, e: 'share', id: 's1', g: 'dead', v: true },
  { s: S, e: 'file', id: 'f1', g: 'share', v: { at: 9, copy: 'c1_link_0a1b2c3d' } },
  { s: S, e: 'file', id: 'f1', g: 'share', v: { at: 9, places: true } },
  { s: S, e: 'share', id: 's3', g: 'info', v: { kind: 'album', target: 'a1', name: 'A', madeAt: 0, count: 0, manifest: { locator: LOCATOR, key: KEY }, pack: null, exposed: [], places: true } },
  { s: S, e: 'app', id: '1c7clnsv53zt7dr7q7rcbt455hxauykaxl4gibkuoao24dfmk2eqq', g: 'allow', v: 5 },
  { s: S, e: 'app', id: 'app1', g: 'allow', v: null },
  { s: S, e: 'app', id: 'app1', g: 'folder', v: 'd1' },
  { s: S, e: 'content', id: 'c1', g: 'omit', k: 'fkn', v: true },
  { s: S, e: 'content', id: 'c1', g: 'omit', k: 'b1', v: false },
  { s: S, e: 'backend', id: 'b6', g: 'config', v: { kind: 'site', name: 'Files', provider: 'memory-2', jar: 'persistent', folder: 'Apps/Drive', encrypted: true, mirror: false } },
  { s: S, e: 'backend', id: 'b7', g: 'config', v: { kind: 'site', name: 'Files', provider: 'm', jar: 'native', folder: 'd'.repeat(255), encrypted: false, mirror: true } },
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
const media = VALID[23] as Record<string, unknown>
const thumbs = VALID[25] as Record<string, unknown>
const album = VALID[28] as Record<string, unknown>
const share = VALID[35] as Record<string, unknown>
const site = VALID.at(-2) as Record<string, unknown>
const withValue = (from: Record<string, unknown>, fields: Record<string, unknown>) => op({ ...from, v: { ...(from.v as object), ...fields } })
const grid = (fields: Record<string, unknown>) => withValue(thumbs, { grid: { pack: 'p1', offset: 0, length: 9, ...fields } })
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
  ['an app allowed at no time', op({ s: S, e: 'app', id: 'app1', g: 'allow', v: true })],
  ['an app without a folder', op({ s: S, e: 'app', id: 'app1', g: 'folder', v: null })],
  ['an app under its whole id', op({ s: S, e: 'app', id: 'fkn:app:1c7c', g: 'allow', v: 5 })],
  ['a yes on a file', op({ s: S, e: 'file', id: 'f1', g: 'allow', v: 5 })],
  ['an app that ended for good', op({ s: S, e: 'app', id: 'app1', g: 'dead', v: true })],
  ['a share that is negative', op({ ...base, g: 'share', v: -1 })],
  ['a share with its own copy without a time', op({ ...base, g: 'share', v: { copy: 'c1' } })],
  ['a share with its own copy with a negative time', op({ ...base, g: 'share', v: { at: -1, copy: 'c1' } })],
  ['a share whose own copy is no id', op({ ...base, g: 'share', v: { at: 9, copy: 'c 1' } })],
  ['a share with its own copy with an extra field', op({ ...base, g: 'share', v: { at: 9, copy: 'c1', name: 'a' } })],
  ['a share that says it leaves places out', op({ ...base, g: 'share', v: { at: 9, places: false } })],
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
  ['a site provider with upper case', withConfig({ provider: 'Memory' }, site)],
  ['a site provider of 33 characters', withConfig({ provider: 'p'.repeat(33) }, site)],
  ['an empty site provider', withConfig({ provider: '' }, site)],
  ['a site jar that is not one of the two', withConfig({ jar: 'ephemeral' }, site)],
  ['an empty site folder', withConfig({ folder: '' }, site)],
  ['a site folder of 256 characters', withConfig({ folder: 'd'.repeat(256) }, site)],
  ['a site folder with a leading slash', withConfig({ folder: '/Drive' }, site)],
  ['a site folder with a trailing slash', withConfig({ folder: 'Drive/' }, site)],
  ['a site folder with a control character', withConfig({ folder: 'Dri\nve' }, site)],
  ['a site folder with a delete character', withConfig({ folder: 'Dri\u007fve' }, site)],
  ['a site config with a url', withConfig({ url: 'https://x/' }, site)],
  ['a site config without its folder', op({ ...site, v: { kind: 'site', name: 'Files', provider: 'memory', jar: 'persistent', encrypted: true, mirror: false } })],
  ['a local config with a url', op({ s: S, e: 'backend', id: 'b5', g: 'config', v: { kind: 'local', name: 'Disk', encrypted: false, mirror: false, url: 'https://x/' } })],
  ['settings under another id', op({ ...settings, id: 'other' })],
  ['settings with an unknown key', op({ ...settings, v: { primary: 'fkn', fknMirror: false, extra: 1 } })],
  ['settings with a primary that is not an id', op({ ...settings, v: { primary: 'a/b', fknMirror: false } })],
  ['storage on a backend', op({ ...settings, e: 'backend' })],
  ['a dead settings', op({ s: S, e: 'settings', id: 'library', g: 'dead', v: true })],
  ['media on a file', op({ ...media, e: 'file' })],
  ['media of an unknown kind', withValue(media, { kind: 'audio' })],
  ['media without a width', op({ ...media, v: { kind: 'image', takenAt: 1, height: 1 } })],
  ['media with an unknown key', withValue(media, { rating: 5 })],
  ['media taken at a fraction', withValue(media, { takenAt: 1.5 })],
  ['media taken at infinity', withValue(media, { takenAt: Infinity })],
  ['media with a negative height', withValue(media, { height: -1 })],
  ['media with a fractional duration', withValue(media, { durationMs: 0.5 })],
  ['media with a zone past 840', withValue(media, { zone: 841 })],
  ['media with a zone below -840', withValue(media, { zone: -841 })],
  ['media with a fractional zone', withValue(media, { zone: 1.5 })],
  ['media with a 101 character camera', withValue(media, { camera: 'c'.repeat(101) })],
  ['media with an empty camera', withValue(media, { camera: '' })],
  ['media with a latitude past 90', withValue(media, { place: [90.5, 0] })],
  ['media with a longitude past 180', withValue(media, { place: [0, -180.5] })],
  ['media with a place of one number', withValue(media, { place: [1] })],
  ['media with a place that is not finite', withValue(media, { place: [Number.NaN, 0] })],
  ['thumbs with an upper case tint', withValue(thumbs, { tint: '#0A0B0C' })],
  ['thumbs with a short tint', withValue(thumbs, { tint: '#abc' })],
  ['thumbs with a tint without its #', withValue(thumbs, { tint: '0a0b0c0' })],
  ['thumbs without a grid', op({ ...thumbs, v: { tint: '#000000' } })],
  ['a slice with a bad pack id', grid({ pack: 'a/b' })],
  ['a slice with a negative offset', grid({ offset: -1 })],
  ['a slice with a fractional length', grid({ length: 1.5 })],
  ['a slice past the safe integers', grid({ offset: 2 ** 53 })],
  ['a slice with an extra field', grid({ extra: 1 })],
  ['seek with 501 frames', withValue(thumbs, { seek: { every: 1, frames: Array.from({ length: 501 }, () => ({ pack: 'p', offset: 0, length: 1 })) } })],
  ['seek without every', withValue(thumbs, { seek: { frames: [] } })],
  ['an album info with an empty name', withValue(album, { name: '' })],
  ['an album info with a name around spaces', withValue(album, { name: ' Trip ' })],
  ['an album info with a slash in its name', withValue(album, { name: 'a/b' })],
  ['an album info with a 256 character name', withValue(album, { name: 'n'.repeat(256) })],
  ['an album info with a control character', withValue(album, { name: 'a\u0007b' })],
  ['an album info without createdAt', op({ ...album, v: { name: 'Trip' } })],
  ['an item without k', op({ s: S, e: 'album', id: 'a1', g: 'item', v: 7 })],
  ['an item with a bad k', op({ s: S, e: 'album', id: 'a1', g: 'item', k: 'a/b', v: 7 })],
  ['an item at a negative time', op({ s: S, e: 'album', id: 'a1', g: 'item', k: 'f1', v: -1 })],
  ['a cover that is not an id', op({ s: S, e: 'album', id: 'a1', g: 'cover', v: 'a/b' })],
  ['info on a content', op({ ...album, e: 'content' })],
  ['thumbs on an album', op({ ...thumbs, e: 'album' })],
  ['a share of an unknown kind', withValue(share, { kind: 'file' })],
  ['a share with a target that is not an id', withValue(share, { target: 'a/b' })],
  ['a share with a name around spaces', withValue(share, { name: ' Trip ' })],
  ['a share made at a fraction', withValue(share, { madeAt: 1.5 })],
  ['a share with a negative count', withValue(share, { count: -1 })],
  ['a share with a manifest on another host', withValue(share, { manifest: { locator: 'https://other.example/123e4567-e89b-42d3-a456-426614174000', key: KEY } })],
  ['a share with an upper case manifest uuid', withValue(share, { manifest: { locator: LOCATOR.toUpperCase().replace('HTTPS://CDN.FKN.APP', 'https://cdn.fkn.app'), key: KEY } })],
  ['a share with a short manifest key', withValue(share, { manifest: { locator: LOCATOR, key: 'short' } })],
  ['a share with a pack missing its key', withValue(share, { pack: { locator: LOCATOR } })],
  ['a share with an exposed pair of one', withValue(share, { exposed: [['c1']] })],
  ['a share with an exposed locator off FKN', withValue(share, { exposed: [['c1', 'u']] })],
  ['a share with too many exposed pairs', withValue(share, { exposed: Array.from({ length: 20_001 }, () => ['c1', LOCATOR]) })],
  ['a share without exposed', op({ ...share, v: { ...(share.v as object), exposed: undefined } })],
  ['a share with an extra field', withValue(share, { ending: false })],
  ['a share info that says it leaves places out', withValue(share, { places: false })],
  ['an album info on a share', op({ ...album, e: 'share' })],
  ['a share info on an album', op({ ...share, e: 'album' })],
  ['an ending that is not boolean', op({ s: S, e: 'share', id: 's1', g: 'ending', v: 1 })],
  ['an ending on an album', op({ s: S, e: 'album', id: 'a1', g: 'ending', v: true })],
  ['an omit without k', op({ s: S, e: 'content', id: 'c1', g: 'omit', v: true })],
  ['an omit with a slash in k', op({ s: S, e: 'content', id: 'c1', g: 'omit', k: 'a/b', v: true })],
  ['an omit that is not boolean', op({ s: S, e: 'content', id: 'c1', g: 'omit', k: 'fkn', v: 1 })],
  ['an omit on a file', op({ s: S, e: 'file', id: 'f1', g: 'omit', k: 'fkn', v: true })],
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
