// Google Drive through its own web API, with the real agent sent as its source into node frames that behave as a
// browser's, against the Google mock. Google keeps many items of one title in a folder, two devices race, pages are
// replaced in the middle of an upload, and a file's bytes sit on another origin behind a confirmation: through all of it
// a path must read as one file, an upload must end as exactly one file of the right bytes, and a sign-out must stop the
// storage instead of failing every file.
import type { MockRequest } from '../../fake/google-service'
import type { GoogleRig } from './google-rig'

import { describe, expect, test } from 'vite-plus/test'

import { createExternalBackend } from '../../../src/backends/external'
import { createBridge } from '../../../src/backends/site/bridge'
import { GOOGLE_DRIVE } from '../../../src/backends/site/google'
import { readAll } from '../../../src/crypto/bytes'
import { DRIVE, FILES, USERCONTENT } from '../../fake/google-service'
import { patterned, same } from '../../pattern'
import { FOLDER, googleRig } from './google-rig'
import { mount, settle, until } from './rig'

const MIB = 1_048_576
const PING = 2_000
const IDLE = 5 * 60_000

const text = async (stream: ReadableStream<Uint8Array>) => new TextDecoder().decode(await readAll(stream))
const hold = () => new Promise<never>(() => {})
const requested = (rig: GoogleRig, line: string) => rig.google.state.log.filter(each => each.startsWith(line)).length
const isList = (request: MockRequest) => request.method === 'GET' && new URL(request.url).pathname === '/drive/v2internal/files'
const isChunk = (request: MockRequest) => request.method === 'PUT' && /^bytes \d+-/.test(request.headers['content-range'] ?? '')
const refuse = (status: number) => (_request: MockRequest, response: { status: number, body: unknown, headers: Record<string, string> }) => {
  response.status = status
  response.body = JSON.stringify({ error: { code: status, errors: [{ reason: 'backendError' }] } })
}

describe('signing in', () => {
  test('with no SAPISID cookie the storage is signed out, and Google is not asked', async () => {
    const rig = await googleRig({ signedIn: false })
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'denied' })
    expect(rig.session.status()).toBe('signed-out')
    expect(rig.google.state.log).toEqual([])
  })

  test('a session Google revoked redirects the page to sign in, which reads as signed out', async () => {
    const rig = await googleRig()
    rig.google.signOut()
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'denied' })
    expect(rig.session.status()).toBe('signed-out')
    expect(requested(rig, 'GET drive.google.com/drive/my-drive')).toBe(2)
    expect(requested(rig, 'GET clients6.google.com')).toBe(0)
  })

  test('a 401 in the middle checks the sign-in again: signed out stops the storage, and signing in brings it back', async () => {
    const rig = await googleRig()
    await rig.store.put('a.txt', new Blob(['abc']))
    rig.google.signOut()
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'denied' })
    expect(rig.session.status()).toBe('signed-out')
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'denied' })
    await rig.signIn()
    expect(await rig.session.signIn()).toBe('authed')
    expect(rig.fake.counts.signIns).toEqual([{
      id: 'google-drive',
      url: GOOGLE_DRIVE.signInUrl,
      domains: GOOGLE_DRIVE.domains,
      jar: 'persistent',
      signedIn: GOOGLE_DRIVE.signedIn,
      reason: 'Keep your Drive files in your Google Drive storage',
      with: 'google',
    }])
    expect([rig.session.status(), await rig.store.size('a.txt')]).toEqual(['ready', 3])
  })

  test('a 401 while still signed in is asked once more with a fresh key, and goes through', async () => {
    const rig = await googleRig()
    await rig.store.put('a.txt', new Blob(['abc']))
    let left = 1
    rig.google.state.after = (request, response) => {
      if (isList(request) && left-- > 0) refuse(401)(request, response)
    }
    const pages = requested(rig, 'GET drive.google.com/drive/my-drive')
    expect(await rig.store.size('a.txt')).toBe(3)
    expect(requested(rig, 'GET drive.google.com/drive/my-drive')).toBe(pages + 1)
  })

  test('the key is the one Drive\'s web app uses, found beside the metadata host when its config does not name it', async () => {
    const rig = await googleRig({ service: { key: 'fallback' } })
    await rig.store.put('a.txt', new Blob(['abc']))
    expect(await text(rig.store.read('a.txt', 0, 3))).toBe('abc')
  })

  test('a page without the key leaves the storage unavailable, not signed out', async () => {
    const rig = await googleRig({ service: { key: 'none' } })
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'unavailable' })
    expect(rig.session.status()).toBe('unknown')
    expect(requested(rig, 'GET clients6.google.com')).toBe(0)
  })

  test('without rootFolderId in the account the root is named by its alias', async () => {
    const rig = await googleRig({ service: { rootFolderId: false } })
    await rig.store.put('deep/a.txt', new Blob(['abc']))
    expect(rig.google.files()).toEqual([`${FOLDER}/deep/a.txt`])
    expect((await rig.store.list('')).map(entry => entry.path)).toEqual(['deep/a.txt'])
  })

  test('each page asks once to run code, the reader\'s on the first read', async () => {
    const rig = await googleRig()
    await rig.store.put('a.txt', new Blob(['abc']))
    expect(rig.fake.counts.allows).toBe(1)
    await text(rig.store.read('a.txt', 0, 3))
    await text(rig.store.read('a.txt', 0, 3))
    expect(rig.fake.counts.allows).toBe(2)
    expect(rig.fake.counts.blanks).toEqual([`${DRIVE}/`, `${USERCONTENT}/`])
  })

  test('a busy answer from Drive\'s page is unavailable, and any other refusal is signed out', async () => {
    const rig = await googleRig()
    for (const status of [503, 429]) {
      rig.google.state.page = status
      await expect(rig.store.size('a.txt'), String(status)).rejects.toMatchObject({ code: 'unavailable', message: `Google Drive is busy (${status}).` })
      expect(rig.session.status()).toBe('unknown')
    }
    rig.google.state.page = 404
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'denied' })
    expect(rig.session.status()).toBe('signed-out')
  })
})

describe('the path model', () => {
  test('folders of one title are searched together, and new items go in the oldest', async () => {
    const rig = await googleRig()
    const newer = rig.google.seed(`${FOLDER}/docs`, { folder: true })
    const older = rig.google.seed(`${FOLDER}/docs`, { folder: true, created: 1 })
    rig.google.seed(`${FOLDER}/docs/b.txt`, { bytes: patterned(2), parent: newer })
    expect(rig.google.folderIds(`${FOLDER}/docs`)).toEqual([older, newer])
    expect((await rig.store.list('docs')).map(entry => entry.path)).toEqual(['docs/b.txt'])
    expect(await rig.store.size('docs/b.txt')).toBe(2)
    await rig.store.put('docs/c.txt', new Blob(['c']))
    await rig.store.copy('docs/b.txt', 'docs/d.txt')
    expect([...rig.google.parentIds(`${FOLDER}/docs/c.txt`), ...rig.google.parentIds(`${FOLDER}/docs/d.txt`)]).toEqual([older, older])
  })

  test('of several files of one title the newest is the file, listed once, and remove deletes every one', async () => {
    const rig = await googleRig()
    rig.google.seed(`${FOLDER}/x.txt`, { bytes: new TextEncoder().encode('older one') })
    rig.google.seed(`${FOLDER}/x.txt`, { bytes: new TextEncoder().encode('newest') })
    rig.google.seed(`${FOLDER}/x.txt`, { bytes: new TextEncoder().encode('the oldest of all'), created: 1 })
    expect(await rig.store.size('x.txt')).toBe(6)
    expect(await text(rig.store.read('x.txt', 0, 100))).toBe('newest')
    expect((await rig.store.list('')).map(entry => [entry.path, entry.size])).toEqual([['x.txt', 6]])
    await rig.store.copy('x.txt', 'y.txt')
    expect(await text(rig.store.read('y.txt', 0, 100))).toBe('newest')
    await rig.store.remove('x.txt')
    expect(rig.google.files()).toEqual([`${FOLDER}/y.txt`])
  })

  test('two sessions racing on one path end with one file, both read the same bytes, and no folder is lost', async () => {
    const rig = await googleRig()
    const other = rig.open()
    await Promise.all([
      rig.store.put('race/one.bin', new Blob([patterned(3_000, 1)])),
      other.store.put('race/one.bin', new Blob([patterned(3_000, 2)])),
      rig.store.put('race/a.txt', new Blob(['a'])),
      other.store.put('race/b.txt', new Blob(['b'])),
    ])
    other.session.close()
    const second = rig.open()
    expect(rig.google.files().filter(path => path.endsWith('one.bin'))).toEqual([`${FOLDER}/race/one.bin`])
    const [kept] = rig.google.bytes(`${FOLDER}/race/one.bin`)
    expect(same(await readAll(rig.store.read('race/one.bin', 0, 3_000)), kept as Uint8Array)).toBe(true)
    expect(same(await readAll(second.store.read('race/one.bin', 0, 3_000)), kept as Uint8Array)).toBe(true)
    for (const store of [rig.store, second.store]) {
      expect((await store.list('race')).map(entry => entry.path).sort()).toEqual(['race/a.txt', 'race/b.txt', 'race/one.bin'])
    }
    second.session.close()
  })

  test('a file the person adds under the same name while a new one is stored stays beside it', async () => {
    const rig = await googleRig()
    let added = false
    rig.google.state.after = request => {
      if (added || !isChunk(request)) return
      added = true
      rig.google.seed(`${FOLDER}/a.txt`, { bytes: new TextEncoder().encode('added by hand'), created: 1 })
    }
    await rig.store.put('a.txt', new Blob(['stored']), { createOnly: true })
    expect(rig.google.bytes(`${FOLDER}/a.txt`).map(bytes => new TextDecoder().decode(bytes)).sort()).toEqual(['added by hand', 'stored'])
  })

  test('a network that goes right after the last byte of a new file leaves it stored, and once', async () => {
    const rig = await googleRig()
    let isAway = false
    rig.google.state.before = () => {
      if (isAway) throw new TypeError('Failed to fetch')
    }
    rig.google.state.after = request => {
      if (isChunk(request)) isAway = true
    }
    await rig.store.put('a.txt', new Blob(['once']), { createOnly: true })
    expect(isAway).toBe(true)
    isAway = false
    expect(await rig.store.size('a.txt')).toBe(4)
  })

  test('one page making many files in a new folder at once makes that folder once', async () => {
    const rig = await googleRig()
    await Promise.all(Array.from({ length: 6 }, (_, index) => rig.store.put(`burst/deeper/${index}.txt`, new Blob([String(index)]))))
    expect(rig.google.folders()).toEqual([FOLDER, `${FOLDER}/burst`, `${FOLDER}/burst/deeper`])
    expect(rig.google.files()).toHaveLength(6)
  })

  test('a Google document, which has no size, and an item in the trash are not files', async () => {
    const rig = await googleRig()
    rig.google.seed(`${FOLDER}/notes`, { mimeType: 'application/vnd.google-apps.document', bytes: patterned(10) })
    rig.google.seed(`${FOLDER}/old.txt`, { bytes: patterned(10), trashed: true })
    rig.google.seed(`${FOLDER}/kept.txt`, { bytes: patterned(4) })
    expect((await rig.store.list('')).map(entry => entry.path)).toEqual(['kept.txt'])
    expect([await rig.store.size('notes'), await rig.store.size('old.txt')]).toEqual([null, null])
    await rig.store.put('old.txt', new Blob(['new']))
    expect(await text(rig.store.read('old.txt', 0, 3))).toBe('new')
  })

  test('a listing follows every page Google answers', async () => {
    const rig = await googleRig({ service: { pageSize: 2 } })
    for (let index = 0; index < 7; index++) rig.google.seed(`${FOLDER}/many/${index}.txt`, { bytes: patterned(index + 1) })
    const listed = (await rig.store.list('many')).map(entry => [entry.path, entry.size]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    expect(listed).toEqual(Array.from({ length: 7 }, (_, index) => [`many/${index}.txt`, index + 1]))
  })

  test('a title with quotes and backslashes is found as written', async () => {
    const rig = await googleRig()
    const path = 'it\'s a \\ test/o\'neil\\x.txt'
    await rig.store.put(path, new Blob(['quoted']))
    expect([await rig.store.size(path), await text(rig.store.read(path, 0, 6))]).toEqual([6, 'quoted'])
    expect((await rig.store.list('it\'s a \\ test')).map(entry => entry.path)).toEqual([path])
  })
})

describe('uploads', () => {
  test('an overwrite leaves one file, of the new bytes', async () => {
    const rig = await googleRig()
    await rig.store.put('o.bin', new Blob([patterned(5_000, 1)]))
    await rig.store.put('o.bin', new Blob([patterned(7_000, 2)]))
    expect(rig.google.files()).toEqual([`${FOLDER}/o.bin`])
    expect(same(rig.google.bytes(`${FOLDER}/o.bin`)[0], patterned(7_000, 2))).toBe(true)
  })

  test('an empty file is made with no upload, read back empty without a request, and overwritten to one', async () => {
    const rig = await googleRig()
    await rig.store.put('empty.bin', new Blob([]))
    await rig.store.put('empty.bin', new Blob([]))
    expect(requested(rig, 'POST clients6.google.com/upload')).toBe(0)
    expect(rig.google.files()).toEqual([`${FOLDER}/empty.bin`])
    expect(await rig.store.size('empty.bin')).toBe(0)
    expect(await text(rig.store.read('empty.bin', 0, 10))).toBe('')
    expect(await text(rig.store.read('empty.bin', 0, 0))).toBe('')
    expect(requested(rig, 'GET drive.usercontent.google.com')).toBe(0)
    await rig.store.put('full.bin', new Blob(['data']))
    await rig.store.put('full.bin', new Blob([]))
    expect(rig.google.files()).toEqual([`${FOLDER}/empty.bin`, `${FOLDER}/full.bin`])
    expect(rig.google.bytes(`${FOLDER}/full.bin`)[0]?.byteLength).toBe(0)
  })

  test('a full Google Drive rejects unavailable and leaves nothing', async () => {
    const rig = await googleRig()
    rig.google.state.full = true
    await expect(rig.store.put('a.bin', new Blob(['data']))).rejects.toMatchObject({ code: 'unavailable', message: 'Google Drive storage is full.' })
    await expect(rig.store.put('b.bin', new Blob([]))).rejects.toMatchObject({ code: 'unavailable' })
    expect(rig.google.files()).toEqual([])
  })

  test('a rate answer, 403 or 429, rejects unavailable, and the next request goes through', async () => {
    const rig = await googleRig()
    await rig.store.put('a.txt', new Blob(['abc']))
    rig.google.state.rate = 2
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'unavailable' })
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'unavailable' })
    expect(await rig.store.size('a.txt')).toBe(3)
  })

  test('a 403 that is not a rate or a full storage rejects denied', async () => {
    const rig = await googleRig()
    rig.google.state.after = (request, response) => {
      if (isList(request)) {
        response.status = 403
        response.body = JSON.stringify({ error: { code: 403, errors: [{ reason: 'insufficientFilePermissions' }] } })
      }
    }
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'denied' })
  })

  test('an aborted upload stops, leaves no file, and its abort at Google is tried and let fail', async () => {
    const rig = await googleRig()
    const stop = new AbortController()
    let chunks = 0
    let deletes = 0
    rig.google.state.before = request => {
      if (isChunk(request) && ++chunks === 2) stop.abort()
      if (request.method === 'OPTIONS' && request.headers['access-control-request-method'] === 'DELETE') deletes++
    }
    await expect(rig.store.put('stopped.bin', new Blob([patterned(20 * MIB)]), { signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' })
    // The abort is sent after the put rejected and signs its request first, which takes longer than a few turns.
    expect(await until(() => deletes === 1, 20_000)).toBe(true)
    expect(requested(rig, 'DELETE clients6.google.com')).toBe(0)
    expect(rig.google.files()).toEqual([])
    expect(await rig.store.size('stopped.bin')).toBe(null)
  })

  const replaced = async (rig: GoogleRig, path: string, bytes: Uint8Array, stream = false) => {
    const blob = new Blob([bytes as Uint8Array<ArrayBuffer>])
    const result = await settle(rig.store.put(path, stream ? { size: blob.size, stream: blob.stream() } : blob), rig.timers, PING)
    expect(result.error).toBe(undefined)
    expect(rig.google.files()).toEqual([`${FOLDER}/${path}`])
    expect(same(rig.google.bytes(`${FOLDER}/${path}`)[0], bytes)).toBe(true)
    expect(same(await readAll(rig.store.read(path, 0, bytes.byteLength)), bytes)).toBe(true)
  }

  test('a page replaced while the upload starts ends with one file of the right bytes', async () => {
    const rig = await googleRig()
    let starts = 0
    rig.google.state.before = request => {
      if (request.method === 'POST' && request.url.includes('/upload/') && ++starts === 1) {
        rig.fake.navigate(DRIVE)
        return hold()
      }
    }
    await replaced(rig, 'begin.bin', patterned(20 * MIB, 3))
    expect(starts).toBe(2)
  })

  test('a page replaced in the middle of a write goes on from what Google holds, sending nothing twice', async () => {
    const rig = await googleRig()
    let chunks = 0
    let taken = 0
    rig.google.state.before = request => {
      if (!isChunk(request)) return
      if (++chunks === 2) {
        rig.fake.navigate(DRIVE)
        return hold()
      }
      taken += request.body?.byteLength ?? 0
    }
    await replaced(rig, 'middle.bin', patterned(20 * MIB, 4))
    expect([chunks, taken]).toEqual([4, 20 * MIB])
  })

  // Google answers the state of a finished upload with its file, so every byte counts as held and nothing starts again.
  test.for([['a Blob', false], ['a stream', true]] as const)(
    '%s whose last write landed before its page was replaced, over an older file, ends with one file and sends no chunk twice',
    async ([, stream]) => {
      const rig = await googleRig()
      await rig.store.put('final.bin', new Blob([patterned(1_000, 9)]))
      const starts = requested(rig, 'POST clients6.google.com/upload')
      let chunks = 0
      rig.google.state.after = request => {
        if (isChunk(request) && ++chunks === 3) {
          rig.fake.navigate(DRIVE)
          return hold()
        }
      }
      await replaced(rig, 'final.bin', patterned(20 * MIB, 5), stream)
      expect([chunks, requested(rig, 'POST clients6.google.com/upload') - starts]).toEqual([3, 1])
    },
  )

  test('a page replaced during the commit, over an older file, ends with one file and sends no chunk again', async () => {
    const rig = await googleRig()
    await rig.store.put('commit.bin', new Blob([patterned(1_000, 9)]))
    let landed = false
    let lists = 0
    let chunks = 0
    rig.google.state.before = request => {
      if (isChunk(request)) chunks++
      if (isChunk(request) && request.headers['content-range']?.endsWith(`/${20 * MIB}`) && request.headers['content-range'].includes(`-${20 * MIB - 1}/`)) landed = true
      else if (landed && isList(request) && ++lists === 3) {
        rig.fake.navigate(DRIVE)
        return hold()
      }
    }
    await replaced(rig, 'commit.bin', patterned(20 * MIB, 6))
    expect(chunks).toBe(3)
  })

  test('a fresh page commits an upload it did not see finish by asking Google, and refuses one not complete', async () => {
    const rig = await googleRig()
    rig.google.seed(`${FOLDER}/fresh.bin`, { bytes: patterned(10), created: 1 })
    const agent = async () => {
      const page = await rig.fake.frames.attach({ iframe: mount(), domains: GOOGLE_DRIVE.domains, jar: 'persistent', blank: `${DRIVE}/` })
      const bridge = createBridge({ page, provider: GOOGLE_DRIVE, folder: FOLDER, schedule: rig.timers.schedule })
      return { call: bridge.call as unknown as (op: string, args: unknown[]) => Promise<unknown>, close: bridge.close }
    }
    const first = await agent()
    const handle = await first.call('begin', ['fresh.bin', 5]) as string
    await first.call('write', [handle, 0, new Uint8Array([1, 2, 3])])
    first.close()
    const fresh = await agent()
    expect(await fresh.call('offset', [handle])).toBe(3)
    await expect(fresh.call('commit', [handle])).rejects.toMatchObject({ code: 'unavailable', message: 'This upload is not complete.' })
    const { location } = JSON.parse(handle) as { location: string }
    const landed = await rig.google.handle({ method: 'PUT', url: location, headers: { 'content-range': 'bytes 3-4/5' }, body: new Uint8Array([4, 5]), origin: null, cookies: {} })
    expect(landed.status).toBe(200)
    expect(await fresh.call('offset', [handle])).toBe(5)
    await fresh.call('commit', [handle])
    expect(rig.google.files()).toEqual([`${FOLDER}/fresh.bin`])
    expect([...rig.google.bytes(`${FOLDER}/fresh.bin`)[0] ?? []]).toEqual([1, 2, 3, 4, 5])
    fresh.close()
  })
})

describe('reads', () => {
  test('the reader page is attached on the first read and kept for the next', async () => {
    const rig = await googleRig()
    await rig.store.put('a.bin', new Blob([patterned(3 * MIB, 1)]))
    expect(rig.fake.origins()).toEqual([DRIVE])
    expect(same(await readAll(rig.store.read('a.bin', MIB - 1, 2 * MIB + 1)), patterned(3 * MIB, 1).slice(MIB - 1, 2 * MIB + 1))).toBe(true)
    expect(await text(rig.store.read('a.bin', 0, 0))).toBe('')
    await readAll(rig.store.read('a.bin', 0, 10))
    expect([rig.fake.origins(), rig.fake.counts.attaches]).toEqual([[DRIVE, USERCONTENT], 2])
  })

  test('an address Drive gives on a googleusercontent.com host is read by its length, its range not being exposed', async () => {
    const rig = await googleRig({ service: { files: 'googleusercontent' } })
    const bytes = patterned(2 * MIB, 5)
    await rig.store.put('far.bin', new Blob([bytes]))
    rig.google.gate(`${FOLDER}/far.bin`)
    expect(same(await readAll(rig.store.read('far.bin', 10, 2 * MIB - 10)), bytes.slice(10, 2 * MIB - 10))).toBe(true)
    expect(requested(rig, `GET ${new URL(FILES).host}/docs/`)).toBe(1)
  })

  test('an answer whose Content-Range names another range is refused', async () => {
    const rig = await googleRig()
    await rig.store.put('a.txt', new Blob(['0123456789']))
    rig.google.state.skewRange = true
    await expect(readAll(rig.store.read('a.txt', 2, 5))).rejects.toMatchObject({ code: 'unavailable', message: 'The file could not be read.' })
    expect(requested(rig, 'POST drive.usercontent.google.com/uc')).toBe(1)
  })

  test('a range past the end is cut at the end, and one starting there asks nothing', async () => {
    const rig = await googleRig()
    await rig.store.put('ten.txt', new Blob(['0123456789']))
    expect(await text(rig.store.read('ten.txt', 5, 100))).toBe('56789')
    const asked = rig.google.state.ranges.length
    expect(await text(rig.store.read('ten.txt', 10, 20))).toBe('')
    expect(await text(rig.store.read('ten.txt', 3, 3))).toBe('')
    expect(rig.google.state.ranges.length).toBe(asked)
  })

  test('a file behind the confirmation page is read through the address Drive gives', async () => {
    const rig = await googleRig()
    await rig.store.put('gated.bin', new Blob([patterned(2 * MIB, 2)]))
    rig.google.gate(`${FOLDER}/gated.bin`)
    expect(same(await readAll(rig.store.read('gated.bin', 0, 2 * MIB)), patterned(2 * MIB, 2))).toBe(true)
    expect(requested(rig, 'POST drive.usercontent.google.com/uc')).toBe(1)
  })

  test('a failed unlock rejects as it failed, and a second refused read rejects unavailable', async () => {
    const rig = await googleRig()
    await rig.store.put('gated.bin', new Blob(['secret']))
    rig.google.gate(`${FOLDER}/gated.bin`)
    rig.google.state.after = (request, response) => {
      if (request.method === 'POST' && request.url.includes('/uc?')) refuse(403)(request, response)
    }
    await expect(readAll(rig.store.read('gated.bin', 0, 6))).rejects.toMatchObject({ code: 'denied' })
    rig.google.state.after = (request, response) => {
      if (request.url.includes('/download?')) refuse(500)(request, response)
    }
    await expect(readAll(rig.store.read('gated.bin', 0, 6))).rejects.toMatchObject({ code: 'unavailable', message: 'The file could not be read.' })
    expect(requested(rig, 'POST drive.usercontent.google.com/uc')).toBe(2)
  })

  test('a read after Google signed out rejects signed out', async () => {
    const rig = await googleRig()
    await rig.store.put('a.txt', new Blob(['abc']))
    rig.google.signOut()
    await expect(readAll(rig.store.read('a.txt', 0, 3))).rejects.toMatchObject({ code: 'denied' })
    expect(rig.session.status()).toBe('signed-out')
  })

  test('the idle timer closes the service\'s page and the reader\'s together', async () => {
    const rig = await googleRig()
    await rig.store.put('a.txt', new Blob(['abc']))
    await text(rig.store.read('a.txt', 0, 3))
    expect(rig.fake.open()).toBe(2)
    rig.timers.fire(IDLE)
    expect(await until(() => rig.fake.open() === 0)).toBe(true)
    expect(await text(rig.store.read('a.txt', 0, 3))).toBe('abc')
    expect(rig.fake.open()).toBe(2)
  })

  test('FKN replacing its own frame closes the service\'s page and the reader\'s at once, and the next read attaches both', async () => {
    const rig = await googleRig()
    await rig.store.put('a.txt', new Blob(['abc']))
    await text(rig.store.read('a.txt', 0, 3))
    rig.fake.replace()
    expect(await until(() => rig.fake.open() === 0)).toBe(true)
    expect(await text(rig.store.read('a.txt', 0, 3))).toBe('abc')
    expect([rig.fake.open(), rig.fake.counts.attaches]).toEqual([2, 4])
  })

  test('the reader address of a reference is the download address, or the one Drive gave on its own file hosts only', () => {
    const { url } = GOOGLE_DRIVE.reader ?? { url: () => '' }
    expect(url({ id: 'a b', size: 1 })).toBe(`${USERCONTENT}/download?id=a%20b&export=download&authuser=0&confirm=t`)
    expect(url({ id: 'x', size: 1, url: `${USERCONTENT}/download?id=x&at=t` })).toBe(`${USERCONTENT}/download?id=x&at=t`)
    for (const good of ['https://doc-0s-8k-docs.googleusercontent.com/docs/x', 'https://a1.docs.googleusercontent.com/x']) expect(url({ id: 'x', size: 1, url: good }), good).toBe(good)
    for (const bad of [
      'http://drive.usercontent.google.com/x',
      'https://example.com/x',
      'https://googleusercontent.com.example.com/x',
      'https://drive.usercontent.google.com:8443/x',
      'https://lh3.googleusercontent.com/x',
      'https://evil.googleusercontent.com/x',
      'https://evil-docs.googleusercontent.com/x',
      'https://docs.googleusercontent.com/x',
      'https://docs.googleusercontent.com.example.org/x',
      'not a url',
    ]) {
      expect(() => url({ id: 'x', size: 1, url: bad }), bad).toThrow(expect.objectContaining({ code: 'unavailable' }))
    }
  })
})

describe('the browser\'s own session', () => {
  test('a Google Drive storage set to it is not served: every operation rejects unavailable, nothing is attached, a sign-in opens nothing and answers unsupported', async () => {
    const rig = await googleRig({ jar: 'native' })
    const refused = { code: 'unavailable', message: 'Google Drive does not work in the browser\'s own session.' }
    await expect(rig.store.size('a.txt')).rejects.toMatchObject(refused)
    await expect(rig.store.put('a.txt', new Blob(['a']))).rejects.toMatchObject(refused)
    await expect(readAll(rig.store.read('a.txt', 0, 1))).rejects.toMatchObject(refused)
    expect(await rig.session.signIn()).toBe('unsupported')
    expect([rig.fake.counts.signIns, rig.fake.counts.windows, rig.fake.counts.attaches]).toEqual([[], 0, 0])
    expect(rig.google.state.log).toEqual(['POST accounts.google.com/signin'])
  })
})

describe('answers Drive does not read', () => {
  const garbled = (match: (request: MockRequest) => boolean, body: string) => (request: MockRequest, response: { status: number, body: unknown, headers: Record<string, string> }) => {
    if (!match(request)) return
    response.status = 200
    response.body = body
    response.headers['content-type'] = body.startsWith('<') ? 'text/html; charset=utf-8' : 'application/json'
  }
  const FIXED = { code: 'unavailable', message: 'Google Drive answered something Drive does not read.' }
  const isAbout = (request: MockRequest) => new URL(request.url).pathname.endsWith('/about')

  test('an HTML page in place of the account is refused with a fixed line that carries nothing of it', async () => {
    const rig = await googleRig()
    rig.google.state.after = garbled(isAbout, '<html><body>secret-account-page</body></html>')
    const error = await rig.store.size('a.txt').catch((caught: unknown) => caught)
    expect(error).toMatchObject(FIXED)
    expect(JSON.stringify(error)).not.toContain('secret')
  })

  test('a cut listing is refused with the same fixed line', async () => {
    const rig = await googleRig()
    await rig.store.put('a.txt', new Blob(['abc']))
    rig.google.state.after = garbled(isList, '{"items":[{"id":"secret-listing-')
    const error = await rig.store.list('').catch((caught: unknown) => caught)
    expect(error).toMatchObject(FIXED)
    expect((error as Error).message).not.toContain('secret')
  })

  test('a cut answer to open a file behind the confirmation page is refused with the same fixed line', async () => {
    const rig = await googleRig()
    await rig.store.put('gated.bin', new Blob(['data']))
    rig.google.gate(`${FOLDER}/gated.bin`)
    rig.google.state.after = garbled(request => request.method === 'POST' && request.url.includes('/uc?'), ')]}\'\n{"downloadUrl":"https://secret-')
    const error = await readAll(rig.store.read('gated.bin', 0, 4)).catch((caught: unknown) => caught)
    expect(error).toMatchObject(FIXED)
    expect((error as Error).message).not.toContain('secret')
  })
})

describe('root-anchored crawl', () => {
  // Google keeps any number of files of one name in a folder, and only one of them is the one Drive took over.
  test('a file from outside the Drive folder is moved to the trash alone, whatever else has its name', async () => {
    const rig = await googleRig()
    const backend = createExternalBackend(
      { id: 'gd1', kind: 'site', name: 'Google', provider: 'google-drive', jar: 'persistent', folder: FOLDER, encrypted: true, mirror: false },
      rig.store,
    )
    const seed = (words: string) => rig.google.seed('Scans/scan.pdf', { bytes: new TextEncoder().encode(words) })
    seed('an older one')
    seed('the passport')
    seed('the lease, scanned later')
    const taken = (storedSize: number) => ({ backendId: 'gd1', locator: '/Scans/scan.pdf', encrypted: false, storedSize })
    await backend.remove(taken(5))
    expect(rig.google.files()).toHaveLength(3)
    await backend.remove(taken(12))
    expect(rig.google.trash()).toEqual(['Scans/scan.pdf'])
    expect(rig.google.bytes('Scans/scan.pdf').map(bytes => new TextDecoder().decode(bytes))).toEqual(['an older one', 'the lease, scanned later'])
    rig.google.state.after = (request, response) => {
      if (request.method === 'POST' && request.url.includes('/trash')) response.status = 404
    }
    await expect(backend.remove(taken(24))).rejects.toMatchObject({ code: 'not-found' })
  })

  test('a listed file is moved to the trash too', async () => {
    const rig = await googleRig()
    const { crawl } = createExternalBackend(
      { id: 'gd1', kind: 'site', name: 'Google', provider: 'google-drive', jar: 'persistent', folder: FOLDER, encrypted: true, mirror: false },
      rig.store,
    )
    rig.google.seed('Scans/scan.pdf', { bytes: patterned(5) })
    await crawl!.remove('Scans/scan.pdf', 5)
    expect([rig.google.files(), rig.google.trash()]).toEqual([[], ['Scans/scan.pdf']])
  })

  test('a listed folder moves whole: every folder of that name, and the documents that are not listed', async () => {
    const rig = await googleRig()
    const { crawl } = createExternalBackend(
      { id: 'gd1', kind: 'site', name: 'Google', provider: 'google-drive', jar: 'persistent', folder: FOLDER, encrypted: true, mirror: false },
      rig.store,
    )
    rig.google.seed('Trip/a.jpg', { bytes: patterned(3) })
    rig.google.seed('Trip/Plan', { mimeType: 'application/vnd.google-apps.document' })
    rig.google.seed('b.jpg', { bytes: patterned(4), parent: rig.google.seed('Trip', { folder: true }) })
    await crawl!.moveFolder!('Trip', 'Years/2025')
    // Asked again, as after a page that was lost before it could answer.
    await crawl!.moveFolder!('Trip', 'Years/2025')
    expect(rig.google.files()).toEqual(['Years/2025/Plan', 'Years/2025/a.jpg', 'Years/2025/b.jpg'])
    expect(rig.google.folders()).toEqual(['Years', 'Years/2025', 'Years/2025'])
  })

  test('of several files of one name the listed one moves, and none goes where another is', async () => {
    const rig = await googleRig()
    const { crawl } = createExternalBackend(
      { id: 'gd1', kind: 'site', name: 'Google', provider: 'google-drive', jar: 'persistent', folder: FOLDER, encrypted: true, mirror: false },
      rig.store,
    )
    for (const size of [5, 6, 7]) rig.google.seed('Scans/scan.pdf', { bytes: patterned(size) })
    rig.google.seed('Kept/lease.pdf', { bytes: patterned(9) })
    await crawl!.move('Scans/scan.pdf', 'Scans/lease.pdf', 7)
    await expect(crawl!.move('Scans/lease.pdf', 'Kept/lease.pdf', 7)).rejects.toMatchObject({ code: 'invalid' })
    await crawl!.move('Scans/lease.pdf', 'lease.pdf', 7)
    expect(rig.google.files()).toEqual(['Kept/lease.pdf', 'Scans/scan.pdf', 'Scans/scan.pdf', 'lease.pdf'])
    expect(rig.google.bytes('lease.pdf').map(bytes => bytes.byteLength)).toEqual([7])
  })

  test('a copy Drive made goes for good and alone, whatever the person keeps under its name beside it', async () => {
    const rig = await googleRig()
    const backend = createExternalBackend(
      { id: 'gd1', kind: 'site', name: 'Google', provider: 'google-drive', jar: 'persistent', folder: FOLDER, encrypted: false, mirror: false },
      rig.store,
    )
    const { replica } = await backend.put(new Blob(['the passport']), { place: { path: 'Scans/scan.pdf' } })
    const path = `${FOLDER}/${replica.locator}`
    rig.google.seed(path, { bytes: new TextEncoder().encode('moved here by hand, from 2020'), created: 1 })
    rig.google.seed(path, { bytes: new TextEncoder().encode('added by hand later on') })
    await backend.remove(replica)
    expect(rig.google.bytes(path).map(bytes => new TextDecoder().decode(bytes)).sort()).toEqual(['added by hand later on', 'moved here by hand, from 2020'])
    expect(rig.google.trash()).toEqual([])
  })

  test('lists and reads third-party files outside the Drive folder while keeping Backend.list scoped to objects/', async () => {
    const rig = await googleRig()
    await rig.store.put('objects/gd1-managed', new Blob(['managed']))
    rig.google.seed('Taxes/2025.txt', { bytes: new TextEncoder().encode('tax-notes') })
    rig.google.seed('root-note.txt', { bytes: new TextEncoder().encode('hello') })

    const backend = createExternalBackend(
      { id: 'gd1', kind: 'site', name: 'Google', provider: 'google-drive', jar: 'persistent', folder: FOLDER, encrypted: true, mirror: false },
      rig.store,
    )
    expect((await backend.list()).map(item => item.locator)).toEqual(['objects/gd1-managed'])

    const crawl = backend.crawl
    expect(crawl).toBeDefined()
    if (!crawl) return
    const crawled = (await crawl.list()).map(item => item.path).sort()
    expect(crawled).toEqual([`${FOLDER}/objects/gd1-managed`, 'Taxes/2025.txt', 'root-note.txt'])

    const source = await crawl.open('Taxes/2025.txt')
    expect(await text(source.read(0, 9))).toBe('tax-notes')
  })

  test('batches parent folders into fewer list queries and emits incremental progress', async () => {
    const rig = await googleRig({ service: { pageSize: 100 } })
    for (let index = 0; index < 26; index++) {
      const name = `folder-${String(index).padStart(2, '0')}`
      rig.google.seed(`${name}/doc.txt`, { bytes: new TextEncoder().encode(`body-${index}`) })
    }
    const before = requested(rig, 'GET clients6.google.com/drive/v2internal/files')
    const batches: string[][] = []
    const found = await rig.store.list('/', entries => {
      batches.push(entries.map(entry => entry.path))
    })
    const requests = requested(rig, 'GET clients6.google.com/drive/v2internal/files') - before
    const expected = Array.from({ length: 26 }, (_, index) => `folder-${String(index).padStart(2, '0')}/doc.txt`).sort()
    expect(found.map(entry => entry.path).sort()).toEqual(expected)
    expect(batches.flat().sort()).toEqual(expected)
    expect(batches.length).toBeGreaterThanOrEqual(2)
    expect(requests).toBeLessThanOrEqual(5)
  })
})
