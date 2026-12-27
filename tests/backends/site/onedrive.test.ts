// OneDrive through its own ODSP v2.0 web API, with the real agent sent as its source into node frames that behave as
// a browser's, against the OneDrive mock. Tokens sit in localStorage and are silently refreshed on a separate OneDrive
// page when missing or expired, SharePoint rejects `?` with HTTP 401 invalidRequest without signing out, and copy runs
// asynchronously through a monitor URL.
import type { MockRequest } from '../../fake/google-service'
import type { OnedriveRig } from './onedrive-rig'

import { describe, expect, test, vi } from 'vite-plus/test'

import { createExternalBackend } from '../../../src/backends/external'
import { createBridge } from '../../../src/backends/site/bridge'
import { ONEDRIVE } from '../../../src/backends/site/onedrive'
import { readAll } from '../../../src/crypto/bytes'
import { platformError } from '../../../src/platform/port'
import { LOGIN_LIVE, ONEDRIVE_ORIGIN, TOKEN_KEY } from '../../fake/onedrive-service'
import { patterned, same } from '../../pattern'
import { FOLDER, onedriveRig } from './onedrive-rig'
import { mount, mounted, settle, until } from './rig'

const MIB = 1_048_576
const PING = 2_000
const IDLE = 5 * 60_000

const text = async (stream: ReadableStream<Uint8Array>) => new TextDecoder().decode(await readAll(stream))
const hold = () => new Promise<never>(() => {})
const requested = (rig: OnedriveRig, line: string) => rig.onedrive.state.log.filter(each => each.startsWith(line)).length
const serviceLoads = (rig: OnedriveRig) => rig.onedrive.state.log.filter(line => line === 'GET onedrive.live.com/').length

const expectClosedRefresh = (rig: OnedriveRig) => {
  expect(rig.fake.counts.attaches).toBe(2)
  expect(rig.fake.counts.blanks).toEqual([ONEDRIVE.appUrl])
  expect(rig.fake.open()).toBe(1)
}

const isChunk = (request: MockRequest) => request.method === 'PUT' && request.url.includes('/uploadSession') && /^bytes \d+-/.test(request.headers['content-range'] ?? '')
const refuse = (status: number, code: string) => (_request: MockRequest, response: { status: number, body: unknown }) => {
  response.status = status
  response.body = JSON.stringify({ error: { code, message: code } })
}

describe('signing in and token refresh', () => {
  test('with no session cookie the storage is signed out, and OneDrive is not asked beyond /drive', async () => {
    const rig = await onedriveRig({ signedIn: false })
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'denied' })
    expect(rig.session.status()).toBe('signed-out')
    expect(rig.onedrive.state.log).toEqual(['GET onedrive.live.com/_api/v2.0/drive'])
  })

  test('a session OneDrive revoked answers signed out, and signing in brings it back', async () => {
    const rig = await onedriveRig()
    await rig.store.put('a.txt', new Blob(['abc']))
    rig.onedrive.signOut()
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'denied' })
    expect(rig.session.status()).toBe('signed-out')
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'denied' })
    await rig.signIn()
    expect(await rig.session.signIn()).toBe('authed')
    expect(rig.fake.counts.signIns).toEqual([{
      id: 'onedrive',
      url: ONEDRIVE.signInUrl,
      domains: ONEDRIVE.domains,
      jar: 'persistent',
      signedIn: ONEDRIVE.signedIn,
      reason: 'Keep your Drive files in your OneDrive storage',
    }])
    expect([rig.session.status(), await rig.store.size('a.txt')]).toEqual(['ready', 3])
  })

  test('a cold start loads OneDrive on a separate attachment and closes it after renewal', async () => {
    const rig = await onedriveRig({ preloadToken: false })
    const attach = vi.spyOn(rig.fake.frames, 'attach')
    expect(rig.fake.storage(ONEDRIVE_ORIGIN).size).toBe(0)
    await rig.store.put('cold.txt', new Blob(['cold-start']))
    expect(await text(rig.store.read('cold.txt', 0, 20))).toBe('cold-start')
    expectClosedRefresh(rig)
    expect(attach.mock.calls.map(([{ blank, jar }]) => [blank, jar])).toEqual([
      [ONEDRIVE.appUrl, 'persistent'], [undefined, 'persistent'],
    ])
    expect(attach.mock.calls[0]![0].iframe).not.toBe(attach.mock.calls[1]![0].iframe)
    expect(rig.fake.counts.allows).toBe(1)
    expect(rig.fake.counts.evaluates).toBe(1)
    expect(rig.fake.storage(ONEDRIVE_ORIGIN).has(TOKEN_KEY)).toBe(true)
  })

  test('a refusal to open the service page stops renewal without a second request', async () => {
    const rig = await onedriveRig()
    expect(await rig.store.size('nothing')).toBeNull()
    const before = serviceLoads(rig)
    const removed = mounted.removed
    rig.onedrive.expireTokens()
    const attach = vi.spyOn(rig.fake.frames, 'attach').mockRejectedValueOnce(platformError('denied', 'Not now'))
    await expect(rig.store.size('again')).rejects.toMatchObject({ code: 'denied' })
    expect(attach).toHaveBeenCalledTimes(1)
    expect(mounted.removed).toBe(removed + 1)
    expect(serviceLoads(rig)).toBe(before)
    expect(rig.fake.open()).toBe(1)
    expect(rig.session.status()).toBe('ready')
  })

  test('a refusal during navigation closes the service page and keeps the original session', async () => {
    const rig = await onedriveRig({ preloadToken: false })
    rig.onedrive.state.before = request => {
      if (request.url === ONEDRIVE.appUrl) throw platformError('denied', 'Not now')
    }
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'denied' })
    expectClosedRefresh(rig)
    expect(rig.session.status()).toBe('ready')
    rig.onedrive.state.before = null
    expect(await rig.store.size('a.txt')).toBeNull()
    expect(rig.fake.counts.attaches).toBe(3)
  })

  test('a page that attaches after FKN restarted closes without navigating or affecting the new session', async () => {
    const rig = await onedriveRig({ preloadToken: false })
    const resume = Promise.withResolvers<void>()
    const attach = rig.fake.frames.attach
    vi.spyOn(rig.fake.frames, 'attach').mockImplementationOnce(attach).mockImplementationOnce(async options => {
      const page = await attach(options)
      await resume.promise
      return page
    })
    const removed = mounted.removed
    const first = rig.store.size('a.txt').catch((error: unknown) => error)
    expect(await until(() => rig.fake.open() === 2)).toBe(true)
    rig.fake.replace()
    expect(await first).toMatchObject({ code: 'unavailable' })
    expect(mounted.removed).toBe(removed + 1)
    expect(await rig.store.size('a.txt')).toBeNull()
    resume.resolve()
    expect(await until(() => rig.fake.open() === 1)).toBe(true)
    expect(serviceLoads(rig)).toBe(1)
    expect(rig.session.status()).toBe('ready')
  })

  test('a service page that never finishes loading closes when renewal times out', async () => {
    const rig = await onedriveRig({ preloadToken: false })
    rig.onedrive.state.before = request => request.url === ONEDRIVE.appUrl ? hold() : undefined
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'unavailable' })
    expect(rig.fake.counts.attaches).toBe(2)
    expect(rig.fake.open()).toBe(1)
    expect(rig.session.status()).toBe('ready')
    rig.onedrive.state.before = null
    expect(await rig.store.size('a.txt')).toBeNull()
    expect(rig.fake.counts.attaches).toBe(3)
    expect(rig.fake.open()).toBe(1)
  })

  test('a sign-out during renewal is recognized even when FKN reports no document', async () => {
    const rig = await onedriveRig({ preloadToken: false })
    rig.onedrive.state.before = request => {
      if (request.url !== ONEDRIVE.appUrl) return
      rig.onedrive.signOut()
      return hold()
    }
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'denied' })
    expectClosedRefresh(rig)
    expect(rig.session.status()).toBe('signed-out')
  })

  test('ending the storage closes both pages while OneDrive loads', async () => {
    const rig = await onedriveRig({ preloadToken: false })
    rig.onedrive.state.before = request => request.url === ONEDRIVE.appUrl ? hold() : undefined
    const result = rig.store.size('a.txt').catch((error: unknown) => error)
    expect(await until(() => rig.fake.open() === 2)).toBe(true)
    rig.session.close()
    expect(await result).toMatchObject({ code: 'unavailable' })
    expect(rig.fake.open()).toBe(0)
  })

  test('a network that goes while the token is refreshed is no sign-out', async () => {
    const rig = await onedriveRig({ preloadToken: false })
    let isAway = false
    rig.onedrive.state.before = request => {
      if (request.url === `${ONEDRIVE_ORIGIN}/`) isAway = true
      if (isAway) throw new TypeError('Failed to fetch')
    }
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'unavailable' })
    expect(isAway).toBe(true)
    expectClosedRefresh(rig)
    expect(rig.session.status()).not.toBe('signed-out')
  })

  test('a 401 unauthenticated while still signed in clears the stale token, refreshes once on the service page, and goes through', async () => {
    const rig = await onedriveRig()
    await rig.store.put('a.txt', new Blob(['abc']))
    const before = serviceLoads(rig)
    rig.onedrive.expireTokens()
    expect(await rig.store.size('a.txt')).toBe(3)
    expect(rig.session.status()).toBe('ready')
    expectClosedRefresh(rig)
    expect(serviceLoads(rig)).toBe(before + 1)
  })

  test('concurrent 401s compare-and-refresh once without clearing the fresh token', async () => {
    const rig = await onedriveRig()
    await rig.store.put('a.txt', new Blob(['one']))
    await rig.store.put('b.txt', new Blob(['two']))
    rig.onedrive.expireTokens()
    const [a, b, listed] = await Promise.all([rig.store.size('a.txt'), rig.store.size('b.txt'), rig.store.list('')])
    expect([a, b, listed.length]).toEqual([3, 3, 2])
    expectClosedRefresh(rig)
  })

  test('a renewal stuck on login.live.com marks the session signed out and rejects denied from the store', async () => {
    const rig = await onedriveRig()
    await rig.store.put('a.txt', new Blob(['abc']))
    rig.onedrive.expireTokens()
    rig.onedrive.state.after = (request, response) => {
      if (new URL(request.url).pathname === '/' && request.method === 'GET') {
        response.status = 302
        response.body = null
        delete response.headers['x-mock-localstorage']
        response.headers.location = `${LOGIN_LIVE}/challenge`
      }
    }
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'denied' })
    expect(rig.session.status()).toBe('signed-out')
    expectClosedRefresh(rig)
  })

  test('an expiring token within 60 s of expiry refreshes proactively before sending the request', async () => {
    const rig = await onedriveRig()
    rig.fake.storage(ONEDRIVE_ORIGIN).set(TOKEN_KEY, JSON.stringify({ expiration: Date.now() + 10_000, value: 'expiring-soon' }))
    await rig.store.put('soon.txt', new Blob(['ok']))
    expectClosedRefresh(rig)
    expect(await rig.store.size('soon.txt')).toBe(2)
  })

  test('a busy answer from /drive is unavailable, and any other non-auth refusal is signed out', async () => {
    const rig = await onedriveRig()
    for (const status of [503, 429]) {
      rig.onedrive.state.page = status
      await expect(rig.store.size('a.txt'), String(status)).rejects.toMatchObject({ code: 'unavailable', message: `OneDrive is busy (${status}).` })
      expect(rig.session.status()).toBe('unknown')
    }
    rig.onedrive.state.page = 404
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'denied' })
    expect(rig.session.status()).toBe('signed-out')
  })

  test('only one blank frame is attached at onedrive.live.com and no reader frame is attached for reads', async () => {
    const rig = await onedriveRig()
    await rig.store.put('a.txt', new Blob(['abc']))
    expect(rig.fake.counts.allows).toBe(1)
    expect(await text(rig.store.read('a.txt', 0, 3))).toBe('abc')
    expect(await text(rig.store.read('a.txt', 0, 3))).toBe('abc')
    expect([rig.fake.counts.allows, rig.fake.counts.blanks]).toEqual([1, [`${ONEDRIVE_ORIGIN}/`]])
  })
})

describe('paths, encoding, and SharePoint errors', () => {
  test('special characters including spaces, plus, hash, percent, single quote and unicode round-trip', async () => {
    const rig = await onedriveRig()
    const names = ['a b+c&d(1).bin', 'hash#pct%quote\'.bin', 'café 日本語.bin']
    for (const name of names) {
      await rig.store.put(`special/${name}`, new Blob([`data:${name}`]))
      expect(await rig.store.size(`special/${name}`)).toBe(new TextEncoder().encode(`data:${name}`).byteLength)
      expect(await text(rig.store.read(`special/${name}`, 0, 100))).toBe(`data:${name}`)
      await rig.store.copy(`special/${name}`, `copied/${name}`)
      expect(await text(rig.store.read(`copied/${name}`, 0, 100))).toBe(`data:${name}`)
    }
    expect((await rig.store.list('special')).map(entry => entry.path).sort()).toEqual(names.map(name => `special/${name}`).sort())
    for (const name of names) {
      await rig.store.remove(`special/${name}`)
      await rig.store.remove(`copied/${name}`)
    }
    expect(rig.onedrive.files()).toEqual([])
  })

  test('SharePoint HTTP 401 invalidRequest on `?` rejects unavailable and keeps the session ready', async () => {
    const rig = await onedriveRig()
    await rig.store.put('ok.txt', new Blob(['fine']))
    await expect(rig.store.put('bad/q?mark.bin', new Blob(['x']))).rejects.toMatchObject({ code: 'unavailable' })
    expect(rig.session.status()).toBe('ready')
    expect(rig.fake.counts.attaches).toBe(1)
    expect(await rig.store.size('ok.txt')).toBe(4)
  })

  test('flat top-level 401 codes distinguish invalidRequest (no refresh) from unauthenticated (refresh and retry)', async () => {
    const rig = await onedriveRig()
    await rig.store.put('ok.txt', new Blob(['fine']))
    let mode: 'invalid' | 'unauth' | 'off' = 'invalid'
    rig.onedrive.state.after = (request, response) => {
      if (!request.url.includes('ok.txt') || mode === 'off') return
      if (mode === 'invalid') {
        response.status = 401
        response.body = JSON.stringify({ code: 'invalidRequest', message: 'Invalid request' })
        return
      }
      mode = 'off'
      response.status = 401
      response.body = JSON.stringify({ code: 'unauthenticated', message: 'Unauthenticated' })
    }
    await expect(rig.store.size('ok.txt')).rejects.toMatchObject({ code: 'unavailable' })
    expect(rig.session.status()).toBe('ready')
    expect(rig.fake.counts.attaches).toBe(1)

    mode = 'unauth'
    expect(await rig.store.size('ok.txt')).toBe(4)
    expect(rig.session.status()).toBe('ready')
    expectClosedRefresh(rig)
  })

  test('a listing follows every @odata.nextLink page OneDrive answers and rejects an untrusted link', async () => {
    const rig = await onedriveRig({ service: { pageSize: 2 } })
    for (let index = 0; index < 7; index++) rig.onedrive.seed(`${FOLDER}/many/${index}.txt`, patterned(index + 1))
    const listed = (await rig.store.list('many')).map(entry => [entry.path, entry.size]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    expect(listed).toEqual(Array.from({ length: 7 }, (_, index) => [`many/${index}.txt`, index + 1]))

    rig.onedrive.state.after = (request, response) => {
      if (request.url.includes('/children')) {
        const parsed = JSON.parse(String(response.body)) as Record<string, unknown>
        if (parsed['@odata.nextLink']) {
          parsed['@odata.nextLink'] = 'https://evil.example.com/next'
          response.body = JSON.stringify(parsed)
        }
      }
    }
    await expect(rig.store.list('many')).rejects.toMatchObject({ code: 'unavailable' })
    expect(rig.onedrive.state.log.some(line => line.includes('evil.example.com'))).toBe(false)
  })

  test('copy creates nested destination folders, honors createOnly, and overwrites when createOnly is false', async () => {
    const rig = await onedriveRig({ service: { copyDelayPolls: 2 } })
    await rig.store.put('src.txt', new Blob(['v1']))
    await rig.store.put('existing.txt', new Blob(['keep']))
    await expect(rig.store.copy('src.txt', 'existing.txt', { createOnly: true })).rejects.toMatchObject({ code: 'exists' })
    expect(await text(rig.store.read('existing.txt', 0, 10))).toBe('keep')
    await rig.store.copy('src.txt', 'existing.txt')
    expect(await text(rig.store.read('existing.txt', 0, 10))).toBe('v1')
    await rig.store.copy('src.txt', 'deep/nest/moved.txt', { createOnly: true })
    expect(await text(rig.store.read('deep/nest/moved.txt', 0, 10))).toBe('v1')
    expect(rig.onedrive.state.log.filter(line => line.includes('/drives/od-drive-0123/items/')).length).toBeGreaterThanOrEqual(4)
  })

  test('folder paths are protected from remove, copy overwrite, and put overwrite', async () => {
    const rig = await onedriveRig()
    await rig.store.put('dir/x.txt', new Blob(['kept']))
    await rig.store.put('src.txt', new Blob(['source']))
    await rig.store.remove('dir')
    expect(await rig.store.size('dir/x.txt')).toBe(4)
    await expect(rig.store.copy('src.txt', 'dir')).rejects.toMatchObject({ code: 'unavailable' })
    await expect(rig.store.put('dir', new Blob(['nope']))).rejects.toMatchObject({ code: 'unavailable' })
    await expect(rig.store.put('dir', new Blob([]))).rejects.toMatchObject({ code: 'unavailable' })
    expect(await text(rig.store.read('dir/x.txt', 0, 10))).toBe('kept')
  })

  test('an overwriting copy keeps the existing destination intact on monitor or PATCH failure, and removes no temp on success', async () => {
    const rig = await onedriveRig()
    await rig.store.put('src.txt', new Blob(['new-bytes']))
    await rig.store.put('dst.txt', new Blob(['old-bytes']))

    rig.onedrive.state.after = (request, response) => {
      if (request.url.includes('/drives/od-drive-0123/items/')) {
        response.status = 500
        response.body = JSON.stringify({ error: { code: 'serviceNotAvailable' } })
      }
    }
    await expect(rig.store.copy('src.txt', 'dst.txt')).rejects.toMatchObject({ code: 'unavailable' })
    expect(await text(rig.store.read('dst.txt', 0, 20))).toBe('old-bytes')
    expect(rig.onedrive.files()).toEqual([`${FOLDER}/dst.txt`, `${FOLDER}/src.txt`])

    rig.onedrive.state.after = null
    rig.onedrive.state.before = request => {
      if (request.method === 'PATCH' && request.url.includes('/drive/items/')) rig.onedrive.state.rate = 1
    }
    await expect(rig.store.copy('src.txt', 'dst.txt')).rejects.toMatchObject({ code: 'unavailable' })
    expect(await text(rig.store.read('dst.txt', 0, 20))).toBe('old-bytes')
    expect(rig.onedrive.files()).toEqual([`${FOLDER}/dst.txt`, `${FOLDER}/src.txt`])

    rig.onedrive.state.before = null
    rig.onedrive.state.after = (request, response) => {
      if (request.method === 'PATCH' && request.url.includes('/drive/items/')) {
        response.status = 502
        response.body = 'bad gateway'
      }
    }
    await expect(rig.store.copy('src.txt', 'dst.txt')).rejects.toMatchObject({ code: 'unavailable' })
    expect(await text(rig.store.read('dst.txt', 0, 20))).toBe('new-bytes')
    expect(rig.onedrive.files()).toEqual([`${FOLDER}/dst.txt`, `${FOLDER}/src.txt`])

    rig.onedrive.state.after = null
    await rig.store.put('dst.txt', new Blob(['old-bytes']))
    await rig.store.copy('src.txt', 'dst.txt')
    expect(await text(rig.store.read('dst.txt', 0, 20))).toBe('new-bytes')
    expect(rig.onedrive.files()).toEqual([`${FOLDER}/dst.txt`, `${FOLDER}/src.txt`])
  })

  test('copy accepts a 303 redirect monitor and a Mirage s-onedrive-live-com.sdbx.app Location header', async () => {
    const rig = await onedriveRig()
    rig.onedrive.state.copy303 = true
    rig.onedrive.state.copyMonitorHost = 's-onedrive-live-com.sdbx.app'
    await rig.store.put('src.txt', new Blob(['via-303']))
    await rig.store.copy('src.txt', 'dst303.txt')
    expect(await text(rig.store.read('dst303.txt', 0, 20))).toBe('via-303')
    expect(rig.onedrive.state.log.some(line => line.startsWith('GET s-onedrive-live-com.sdbx.app/'))).toBe(true)
  })
})

describe('uploads', () => {
  test('an empty file uses simple PUT without an upload session and reads back empty', async () => {
    const rig = await onedriveRig()
    await rig.store.put('empty.bin', new Blob([]))
    await rig.store.put('empty.bin', new Blob([]))
    expect(requested(rig, 'POST onedrive.live.com/')).toBe(0)
    expect(rig.onedrive.files()).toEqual([`${FOLDER}/empty.bin`])
    expect(await rig.store.size('empty.bin')).toBe(0)
    expect(await text(rig.store.read('empty.bin', 0, 10))).toBe('')
    expect(await text(rig.store.read('empty.bin', 0, 0))).toBe('')
    expect(requested(rig, 'GET onedrive.live.com/personal/0123456789abcdef/_layouts/15/download.aspx')).toBe(0)
    await rig.store.put('full.bin', new Blob(['data']))
    await rig.store.put('full.bin', new Blob([]))
    expect(rig.onedrive.bytes(`${FOLDER}/full.bin`)[0]?.byteLength).toBe(0)
  })

  test('quota full, rate limits, and 403 map to the right error codes', async () => {
    const rig = await onedriveRig()
    await rig.store.put('a.txt', new Blob(['abc']))
    rig.onedrive.state.full = true
    await expect(rig.store.put('b.bin', new Blob(['data']))).rejects.toMatchObject({ code: 'unavailable', message: 'OneDrive storage is full.' })
    await expect(rig.store.put('c.bin', new Blob([]))).rejects.toMatchObject({ code: 'unavailable', message: 'OneDrive storage is full.' })
    rig.onedrive.state.full = false

    rig.onedrive.state.rate = 2
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'unavailable' })
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'unavailable' })
    expect(await rig.store.size('a.txt')).toBe(3)

    rig.onedrive.state.after = (request, response) => {
      if (request.url.includes('a.txt')) refuse(403, 'accessDenied')(request, response)
    }
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'denied' })
  })

  test('ONEDRIVE uploads use 320 KiB aligned 5 MiB chunks and unaligned non-final chunks are rejected by the mock', async () => {
    expect(ONEDRIVE.uploadChunk).toBe(5 * MIB)
    expect((ONEDRIVE.uploadChunk ?? 0) % 327_680).toBe(0)
    const rig = await onedriveRig()
    const bytes = patterned(12 * MIB, 7)
    const sizes: number[] = []
    rig.onedrive.state.before = request => {
      if (isChunk(request) && request.body) sizes.push(request.body.byteLength)
    }
    await rig.store.put('aligned.bin', new Blob([bytes]))
    expect(sizes).toEqual([5 * MIB, 5 * MIB, 2 * MIB])
    expect(same(await readAll(rig.store.read('aligned.bin', 0, 12 * MIB)), bytes)).toBe(true)

    const page = await rig.fake.frames.attach({ iframe: mount(), domains: ONEDRIVE.domains, jar: 'persistent', blank: `${ONEDRIVE_ORIGIN}/` })
    const bridge = createBridge({ page, provider: ONEDRIVE, folder: FOLDER, schedule: rig.timers.schedule })
    const call = bridge.call as unknown as (op: string, args: unknown[]) => Promise<unknown>
    const handle = await call('begin', ['bad-align.bin', 9 * MIB]) as string
    const { url } = JSON.parse(handle) as { url: string }
    const rejected = await rig.onedrive.handle({
      method: 'PUT',
      url,
      headers: { 'content-range': `bytes 0-${8 * MIB - 1}/${9 * MIB}` },
      body: new Uint8Array(8 * MIB),
      origin: null,
      cookies: {},
    })
    expect(rejected.status).toBe(400)
    await call('abort', [handle])
    bridge.close()
  })

  test('an aborted upload cancels the session with DELETE and leaves no file', async () => {
    const rig = await onedriveRig()
    const stop = new AbortController()
    let chunks = 0
    rig.onedrive.state.before = request => {
      if (isChunk(request) && ++chunks === 2) stop.abort()
    }
    await expect(rig.store.put('stopped.bin', new Blob([patterned(12 * MIB)]), { signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(await until(() => requested(rig, 'DELETE onedrive.live.com/') === 1, 20_000)).toBe(true)
    expect(rig.onedrive.files()).toEqual([])
    expect(await rig.store.size('stopped.bin')).toBe(null)
  })

  const replaced = async (rig: OnedriveRig, path: string, bytes: Uint8Array, stream = false) => {
    const blob = new Blob([bytes as Uint8Array<ArrayBuffer>])
    const result = await settle(rig.store.put(path, stream ? { size: blob.size, stream: blob.stream() } : blob), rig.timers, PING)
    expect(result.error).toBe(undefined)
    expect(rig.onedrive.files()).toEqual([`${FOLDER}/${path}`])
    expect(same(rig.onedrive.bytes(`${FOLDER}/${path}`)[0], bytes)).toBe(true)
    expect(same(await readAll(rig.store.read(path, 0, bytes.byteLength)), bytes)).toBe(true)
  }

  test('a page replaced during begin or write resumes from nextExpectedRanges without sending chunks twice', async () => {
    const rig = await onedriveRig()
    let starts = 0
    rig.onedrive.state.before = request => {
      if (request.method === 'POST' && request.url.includes('createUploadSession') && ++starts === 1) {
        rig.fake.navigate(ONEDRIVE_ORIGIN)
        return hold()
      }
    }
    await replaced(rig, 'begin.bin', patterned(12 * MIB, 3))
    expect(starts).toBe(2)

    await rig.store.remove('begin.bin')
    let chunks = 0
    let taken = 0
    rig.onedrive.state.before = request => {
      if (!isChunk(request)) return
      if (++chunks === 2) {
        rig.fake.navigate(ONEDRIVE_ORIGIN)
        return hold()
      }
      taken += request.body?.byteLength ?? 0
    }
    await replaced(rig, 'middle.bin', patterned(12 * MIB, 4))
    expect([chunks, taken]).toEqual([4, 12 * MIB])
  })

  // OneDrive deletes uploadSession on completion (GET returns 404 itemNotFound); upload.ts checks cTag/size and completes without re-sending chunks.
  test.for([['a Blob', false], ['a stream', true]] as const)(
    '%s whose final chunk landed before page replacement finishes when offset returns 404 and size matches',
    async ([, stream]) => {
      const rig = await onedriveRig()
      await rig.store.put('final.bin', new Blob([patterned(1_000, 9)]))
      const starts = requested(rig, 'POST onedrive.live.com/')
      let chunks = 0
      rig.onedrive.state.after = request => {
        if (isChunk(request) && ++chunks === 3) {
          rig.fake.navigate(ONEDRIVE_ORIGIN)
          return hold()
        }
      }
      await replaced(rig, 'final.bin', patterned(12 * MIB, 5), stream)
      expect([chunks, requested(rig, 'POST onedrive.live.com/') - starts]).toEqual([3, 1])
    },
  )

  test('a fresh agent commits a completed upload even after uploadSession returns 404, and refuses one aborted or incomplete', async () => {
    const rig = await onedriveRig()
    const CHUNK = 327_680
    const TOTAL = CHUNK + 2
    const first = patterned(CHUNK, 1)
    const page = await rig.fake.frames.attach({ iframe: mount(), domains: ONEDRIVE.domains, jar: 'persistent', blank: `${ONEDRIVE_ORIGIN}/` })
    const bridge = createBridge({ page, provider: ONEDRIVE, folder: FOLDER, schedule: rig.timers.schedule })
    const call = bridge.call as unknown as (op: string, args: unknown[]) => Promise<unknown>
    const handle = await call('begin', ['fresh.bin', TOTAL]) as string
    await call('write', [handle, 0, first])
    await expect(call('commit', [handle])).rejects.toMatchObject({ code: 'unavailable', message: 'This upload is not complete.' })
    const { url } = JSON.parse(handle) as { url: string }
    const landed = await rig.onedrive.handle({ method: 'PUT', url, headers: { 'content-range': `bytes ${CHUNK}-${TOTAL - 1}/${TOTAL}` }, body: new Uint8Array([4, 5]), origin: null, cookies: {} })
    expect(landed.status).toBe(201)
    expect(await call('offset', [handle])).toBe(TOTAL)
    await call('commit', [handle])
    expect(rig.onedrive.files()).toEqual([`${FOLDER}/fresh.bin`])
    const stored = rig.onedrive.bytes(`${FOLDER}/fresh.bin`)[0]
    expect(same(stored?.subarray(0, CHUNK), first)).toBe(true)
    expect([...stored?.subarray(CHUNK) ?? []]).toEqual([4, 5])

    // An aborted session overwriting a same-size file still has the same cTag, so offset rejects not-found rather than falsely succeeding.
    const aborted = await call('begin', ['fresh.bin', TOTAL]) as string
    await call('abort', [aborted])
    await expect(call('offset', [aborted])).rejects.toMatchObject({ code: 'not-found' })
    bridge.close()
  })

  test('a 200 session answer with missing or empty nextExpectedRanges rejects unavailable rather than reporting complete', async () => {
    const rig = await onedriveRig()
    const CHUNK = 327_680
    const page = await rig.fake.frames.attach({ iframe: mount(), domains: ONEDRIVE.domains, jar: 'persistent', blank: `${ONEDRIVE_ORIGIN}/` })
    const bridge = createBridge({ page, provider: ONEDRIVE, folder: FOLDER, schedule: rig.timers.schedule })
    const call = bridge.call as unknown as (op: string, args: unknown[]) => Promise<unknown>
    const handle = await call('begin', ['odd-range.bin', CHUNK + 2]) as string
    await call('write', [handle, 0, patterned(CHUNK, 2)])
    rig.onedrive.state.after = (request, response) => {
      if (request.method === 'GET' && request.url.includes('/uploadSession')) {
        response.status = 200
        response.body = JSON.stringify({ nextExpectedRanges: [] })
      }
    }
    await expect(call('offset', [handle])).rejects.toMatchObject({ code: 'unavailable' })
    await expect(call('commit', [handle])).rejects.toMatchObject({ code: 'unavailable', message: 'This upload is not complete.' })
    rig.onedrive.state.after = null
    await call('abort', [handle])
    bridge.close()
  })
})

describe('reads', () => {
  test('ranged reads cross MiB chunks directly from the same frame with zero extra attaches', async () => {
    const rig = await onedriveRig()
    const bytes = patterned(3 * MIB, 1)
    await rig.store.put('a.bin', new Blob([bytes]))
    expect(same(await readAll(rig.store.read('a.bin', MIB - 1, 2 * MIB + 1)), bytes.slice(MIB - 1, 2 * MIB + 1))).toBe(true)
    expect(await text(rig.store.read('a.bin', 0, 0))).toBe('')
    expect([rig.fake.origins(), rig.fake.counts.attaches]).toEqual([[ONEDRIVE_ORIGIN], 1])
  })

  test('an answer whose Content-Range names another range is refused', async () => {
    const rig = await onedriveRig()
    await rig.store.put('a.txt', new Blob(['0123456789']))
    rig.onedrive.state.skewRange = true
    await expect(readAll(rig.store.read('a.txt', 2, 5))).rejects.toMatchObject({ code: 'unavailable' })
  })

  test('a range past the end is cut at the end, and one starting there asks nothing of the download host', async () => {
    const rig = await onedriveRig()
    await rig.store.put('ten.txt', new Blob(['0123456789']))
    expect(await text(rig.store.read('ten.txt', 5, 100))).toBe('56789')
    const asked = rig.onedrive.state.ranges.length
    expect(await text(rig.store.read('ten.txt', 10, 20))).toBe('')
    expect(await text(rig.store.read('ten.txt', 3, 3))).toBe('')
    expect(rig.onedrive.state.ranges.length).toBe(asked)
  })

  test('an untrusted download address is refused before fetching it', async () => {
    const rig = await onedriveRig()
    await rig.store.put('a.txt', new Blob(['abc']))
    for (const bad of ['http://onedrive.live.com/dl', 'https://evil.example.com/dl', 'https://onedrive.live.com.evil.com/dl', 'https://contoso.sharepoint.com/dl', 'https://1drv.com/dl', 'not-a-url']) {
      rig.onedrive.state.after = (request, response) => {
        if (request.url.includes('a.txt') && request.method === 'GET') {
          const parsed = JSON.parse(String(response.body)) as Record<string, unknown>
          parsed['@content.downloadUrl'] = bad
          response.body = JSON.stringify(parsed)
        }
      }
      await expect(readAll(rig.store.read('a.txt', 0, 3)), bad).rejects.toMatchObject({ code: 'unavailable', message: 'OneDrive gave an address it does not keep files at.' })
    }
  })

  test('the idle timer closes the attached frame, and a later read opens a fresh one cleanly', async () => {
    const rig = await onedriveRig()
    await rig.store.put('a.txt', new Blob(['abc']))
    expect(rig.fake.open()).toBe(1)
    rig.timers.fire(IDLE)
    expect(await until(() => rig.fake.open() === 0)).toBe(true)
    expect(await text(rig.store.read('a.txt', 0, 3))).toBe('abc')
    expect(rig.fake.open()).toBe(1)
  })
})

describe('the browser\'s own session', () => {
  test('a OneDrive storage set to native is not served: every operation rejects unavailable and signIn answers unsupported', async () => {
    const rig = await onedriveRig({ jar: 'native' })
    const refused = { code: 'unavailable', message: 'OneDrive does not work in the browser\'s own session.' }
    await expect(rig.store.size('a.txt')).rejects.toMatchObject(refused)
    await expect(rig.store.put('a.txt', new Blob(['a']))).rejects.toMatchObject(refused)
    await expect(readAll(rig.store.read('a.txt', 0, 1))).rejects.toMatchObject(refused)
    expect(await rig.session.signIn()).toBe('unsupported')
    expect([rig.fake.counts.signIns, rig.fake.counts.windows, rig.fake.counts.attaches]).toEqual([[], 0, 0])
    expect(rig.onedrive.state.log).toEqual([`POST ${new URL(LOGIN_LIVE).host}/signin`, `GET ${new URL(ONEDRIVE_ORIGIN).host}/`])
  })
})

describe('answers OneDrive does not read', () => {
  const garbled = (match: (request: MockRequest) => boolean, body: string) => (request: MockRequest, response: { status: number, body: unknown, headers: Record<string, string> }) => {
    if (!match(request)) return
    response.status = 200
    response.body = body
    response.headers['content-type'] = body.startsWith('<') ? 'text/html; charset=utf-8' : 'application/json'
  }
  const FIXED = { code: 'unavailable', message: 'OneDrive answered something Drive does not read.' }

  test('an HTML page in place of /drive is refused with a fixed line carrying nothing of it', async () => {
    const rig = await onedriveRig()
    rig.onedrive.state.after = garbled(request => request.url.endsWith('/_api/v2.0/drive'), '<html><body>secret-account-page</body></html>')
    const error = await rig.store.size('a.txt').catch((caught: unknown) => caught)
    expect(error).toMatchObject(FIXED)
    expect(JSON.stringify(error)).not.toContain('secret')
  })

  test('a cut listing JSON is refused with the same fixed line', async () => {
    const rig = await onedriveRig()
    await rig.store.put('a.txt', new Blob(['abc']))
    rig.onedrive.state.after = garbled(request => request.url.includes('/children'), '{"value":[{"id":"secret-listing-')
    const error = await rig.store.list('').catch((caught: unknown) => caught)
    expect(error).toMatchObject(FIXED)
    expect((error as Error).message).not.toContain('secret')
  })
})

describe('root-anchored crawl', () => {
  test('a file from outside the Drive folder is moved to the recycle bin, unless another has taken its place', async () => {
    const rig = await onedriveRig()
    const backend = createExternalBackend(
      { id: 'od1', kind: 'site', name: 'OneDrive', provider: 'onedrive', jar: 'persistent', folder: FOLDER, encrypted: true, mirror: false },
      rig.store,
    )
    rig.onedrive.seed('Scans/scan.pdf', new TextEncoder().encode('the lease'))
    const taken = (storedSize: number) => ({ backendId: 'od1', locator: '/Scans/scan.pdf', encrypted: false, storedSize })
    await backend.remove(taken(12))
    expect([rig.onedrive.files(), rig.onedrive.state.recycled]).toEqual([['Scans/scan.pdf'], []])
    await backend.remove(taken(9))
    expect([rig.onedrive.files(), rig.onedrive.state.recycled]).toEqual([[], ['Scans/scan.pdf']])
    rig.onedrive.seed('Scans/scan.pdf', new TextEncoder().encode('the lease'))
    rig.onedrive.state.after = (request, response) => {
      if (request.method === 'DELETE') response.status = 404
    }
    await expect(backend.remove(taken(9))).rejects.toMatchObject({ code: 'not-found' })
  })

  test('a listed file or folder moves to where nothing is, also when it is asked for again', async () => {
    const rig = await onedriveRig()
    const { crawl } = createExternalBackend(
      { id: 'od1', kind: 'site', name: 'OneDrive', provider: 'onedrive', jar: 'persistent', folder: FOLDER, encrypted: true, mirror: false },
      rig.store,
    )
    for (const path of ['Trip/a.txt', 'Trip/Days/b.txt', 'Kept/a.txt']) rig.onedrive.seed(path, new TextEncoder().encode(path))
    for (let time = 0; time < 2; time++) await crawl!.moveFolder!('Trip', 'Years/2025')
    for (let time = 0; time < 2; time++) await crawl!.move('Years/2025/a.txt', 'Years/2025/z.txt', 10)
    await expect(crawl!.move('Years/2025/Days/b.txt', 'Kept/a.txt', 15)).rejects.toMatchObject({ code: 'invalid' })
    await expect(crawl!.moveFolder!('Years/2025', 'Kept')).rejects.toMatchObject({ code: 'invalid' })
    expect(rig.onedrive.files()).toEqual(['Kept/a.txt', 'Years/2025/Days/b.txt', 'Years/2025/z.txt'])
  })

  test('a copy Drive made goes for good, unless another file has taken its place', async () => {
    const rig = await onedriveRig()
    const backend = createExternalBackend(
      { id: 'od1', kind: 'site', name: 'OneDrive', provider: 'onedrive', jar: 'persistent', folder: FOLDER, encrypted: false, mirror: false },
      rig.store,
    )
    const { replica } = await backend.put(new Blob(['the lease']), { place: { path: 'Scans/scan.pdf' } })
    await backend.remove({ ...replica, storedSize: 12 })
    expect(rig.onedrive.files()).toEqual([`${FOLDER}/Scans/scan.pdf`])
    await backend.remove(replica)
    expect([rig.onedrive.files(), rig.onedrive.state.recycled]).toEqual([[], []])
  })

  test('lists and reads third-party files outside the Drive folder while keeping Backend.list scoped to objects/', async () => {
    const rig = await onedriveRig()
    await rig.store.put('objects/od1-managed', new Blob(['managed']))
    rig.onedrive.seed('Taxes/2025.txt', new TextEncoder().encode('onedrive-notes'))
    rig.onedrive.seed('external.txt', new TextEncoder().encode('ext'))

    const backend = createExternalBackend(
      { id: 'od1', kind: 'site', name: 'OneDrive', provider: 'onedrive', jar: 'persistent', folder: FOLDER, encrypted: true, mirror: false },
      rig.store,
    )
    expect((await backend.list()).map(item => item.locator)).toEqual(['objects/od1-managed'])

    const crawl = backend.crawl
    expect(crawl).toBeDefined()
    if (!crawl) return
    const crawled = (await crawl.list()).map(item => item.path).sort()
    expect(crawled).toEqual([`${FOLDER}/objects/od1-managed`, 'Taxes/2025.txt', 'external.txt'])

    const source = await crawl.open('Taxes/2025.txt')
    expect(await text(source.read(0, 14))).toBe('onedrive-notes')
  })
})
